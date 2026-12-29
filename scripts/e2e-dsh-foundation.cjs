'use strict';

// Exercise the embedded runtime with Electron's actual profile manager and Typert client.
// --resources <dir> exercises a previously packaged application's Resources directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { removeTree } = require('./dsh-remove-tree.cjs');
const { verifySessionImages } = require('./verify-dsh-session-images.cjs');

const LOG_TAG = '[e2e-dsh]';
const rootDir = path.resolve(__dirname, '..');
// Match the pinned native picker's Win32 DIALOG_TITLE, including in packaged builds.
const PICKER_DIALOG_TITLE = 'Select folder';

function log(message) {
  console.log(`${LOG_TAG} ${message}`);
}

function fail(message) {
  throw new Error(message);
}

// Keep enough startup context to identify an unloaded bundle on a hosted
// runner, without publishing raw child output, launch URLs or credentials.
async function startIsolatedHost(host, marker) {
  const hints = new Set();
  function onLog({ text }) {
    const tokens = text.match(/\b(?:ERR_[A-Z_]+|EACCES|EPERM|ENOENT|ENAMETOOLONG|MODULE_NOT_FOUND|\w+Error)\b|@(?:lobsterai|deepseek-ai)\/[\w-]+/g);
    for (const token of tokens || []) if (hints.size < 16) hints.add(token);
  }
  host.on('log', onLog);
  try {
    await host.start();
  } catch (error) {
    const home = host.getStatus().dshHomeDir;
    const sameVolume = path.parse(home).root === path.parse(rootDir).root;
    log(`Startup failed: sameVolume=${sameVolume} externalPluginLoaded=${fs.existsSync(marker)} hints=${[...hints].join(',')}`);
    throw error;
  } finally {
    host.off('log', onLog);
  }
}

function electronRuntimeFor(resourcesDir) {
  if (!resourcesDir) return require('electron');
  const { executableName, productName } = require('../electron-builder.json');
  if (process.platform === 'darwin') {
    const helper = productName + ' Helper';
    return path.resolve(resourcesDir, '..', 'Frameworks', helper + '.app', 'Contents', 'MacOS', helper);
  }
  return path.resolve(resourcesDir, '..', executableName + (process.platform === 'win32' ? '.exe' : ''));
}

// Keep the event loop servicing the live DSH connections during long checks.
async function step(description, command, args, options = {}) {
  log(`>> ${description}`);
  const child = spawn(command, args, {
    stdio: 'inherit',
    cwd: rootDir,
    shell: process.platform === 'win32' && command === 'npm',
    ...options,
  });
  const [code, signal] = await once(child, 'close');
  if (code !== 0) {
    fail(`${description} exited with ${signal || `code ${code}`}`);
  }
}

// A native folder chooser is a dialog, and may not be its process's main window.
function createPickerDialogCounter(runtimeDir) {
  const koffi = require(path.join(runtimeDir, 'node_modules', 'koffi'));
  const user32 = koffi.load('user32.dll');
  const findNext = user32.func('__stdcall', 'FindWindowExW', 'void *', ['void *', 'void *', 'str16', 'str16']);
  const isVisible = user32.func('__stdcall', 'IsWindowVisible', 'int', ['void *']);
  return () => {
    let count = 0;
    let window = findNext(null, null, '#32770', PICKER_DIALOG_TITLE);
    while (window) {
      if (isVisible(window)) count += 1;
      window = findNext(null, window, '#32770', PICKER_DIALOG_TITLE);
    }
    return count;
  };
}

function countFiles(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    total += entry.isDirectory() ? countFiles(path.join(dir, entry.name)) : 1;
  }
  return total;
}

// Use only the throwaway home. Never print a document or launch credential
// in an assertion diff. This also runs against packaged Windows resources.
async function verifyCredentialRecovery(host) {
  const home = host.getStatus().dshHomeDir;
  const doc = path.join(home, '.credentials.yaml');
  const lock = doc + '.lock';
  const bytes = fs.readFileSync(doc);
  const originalTime = fs.statSync(doc).mtimeMs;
  const old = new Date(Date.now() - 60_000);
  const owner = String(process.pid) + '\n';
  fs.writeFileSync(lock, owner, { flag: 'wx', mode: 0o600 });
  fs.utimesSync(lock, old, old);
  await host.restart();
  assert(host.isReady() && fs.readFileSync(lock, 'utf8') === owner, 'Read-only boot disturbed a live writer');
  await host.stop();
  fs.unlinkSync(lock);

  const writer = fs.openSync(lock, 'wx', 0o600);
  try {
    fs.utimesSync(lock, old, old);
    await host.restart();
    assert(host.isReady() && fs.statSync(lock).size === 0, 'An open empty lock was taken over');
  } finally {
    fs.closeSync(writer);
    await host.stop();
  }
  await host.restart();
  assert(host.isReady() && !fs.existsSync(lock), 'An abandoned empty credential lock survived restart');
  assert(fs.readFileSync(doc).equals(bytes) && fs.statSync(doc).mtimeMs === originalTime, 'Restart rewrote credentials');
  await host.stop();
  log('Read-only browser auth, live writer protection and empty credential lock recovery passed.');
}

const E2E_EXTERNAL_PLUGIN_NAME = '@dsh-external/dsh-e2e-loader-probe';

async function verifyBundleRecovery(host, cwd, sessionId) {
  const {
    DSH_CHANNELS_BUNDLE_NAME, DSH_CHANNELS_ROUTE_PATH, DSH_HOST_BUNDLE_NAME, DshChannelsAction, DshOpsAction,
  } = require('../dist-electron/shared/dshEngine/hostConstants.js');
  const { managedBundlePaths } = require('../dist-electron/main/libs/dsh/dshManagedBundles.js');
  const { dshHomeDir, profileDir } = host.getStatus();
  const copies = managedBundlePaths(dshHomeDir);
  const targets = [[DSH_HOST_BUNDLE_NAME, copies.host], [DSH_CHANNELS_BUNDLE_NAME, copies.channels]];
  assert.equal(path.dirname(dshHomeDir), cwd);
  const realHome = fs.realpathSync.native(cwd);
  for (let round = 1; round <= 3; round++) {
    await host.stop();
    for (const [name, target] of targets) {
      const link = path.join(profileDir, 'node_modules', name);
      const expected = path.join(realHome, path.relative(cwd, target));
      assert(!path.relative(realHome, expected).startsWith('..'));
      assert.equal(fs.realpathSync.native(target), expected);
      assert.equal(fs.realpathSync.native(link), expected);
      // Reproduce the empty target left by older Electron junction cleanup,
      // exclusively inside the throwaway home. Also exercise missing links.
      for (const entry of fs.readdirSync(target)) removeTree(path.join(target, entry));
      if (round === 2) fs.unlinkSync(link);
    }
    if (round === 3) await host.restart({ repairProfile: true });
    else await host.start();
    const client = host.getClient();
    assert((await client.callOps(DshOpsAction.Health)).pluginsReady.approvalGuard);
    assert(!host.getStatus().channelsUnavailable);
    const result = await client.postAuthenticatedRoute(DSH_CHANNELS_ROUTE_PATH,
      JSON.stringify({ action: DshChannelsAction.ListStatus }), AbortSignal.timeout(6000));
    assert.equal(result.status, 200);
    assert(Array.isArray(JSON.parse(result.body).result.statuses));
    assert.equal((await client.getSessionProjections(sessionId)).values.title, '改'.repeat(26));
    assert((await client.createSession({ cwd })).sessionId);
    log(`Bundle recovery ${round}/3 passed: host health, channels, history and session creation.`);
  }
}

async function verifyProfileRecovery(host, sessionId, cwd) {
  const { DshProfileRecoveryState: State } = require('../dist-electron/shared/dshEngine/pluginRecovery.js');
  const { DshHostPhase, DshOpsAction, DshPermissionPreset } = require('../dist-electron/shared/dshEngine/hostConstants.js');
  const { profileDir, dshHomeDir } = host.getStatus();
  const patch = path.join(profileDir, 'cordis.patch.yml');
  const homePatch = path.join(dshHomeDir, 'cordis.patch.yml');
  const marker = path.join(dshHomeDir, 'e2e-external-plugin-loaded.json');
  const credentials = path.join(dshHomeDir, '.credentials.yaml');
  const original = fs.readFileSync(patch);
  const account = fs.readFileSync(credentials);
  const phases = [];
  const parseErrors = [];
  host.on('phaseChange', phase => phases.push(phase));
  host.on('log', ({ text }) => {
    if (text.includes('failed to parse patches')) parseErrors.push(text);
  });
  await host.setPermissionPreset(DshPermissionPreset.ReadOnly);
  await host.setPermissionPreset(DshPermissionPreset.ReadOnly, sessionId);
  await host.stop();
  fs.unlinkSync(marker);
  fs.writeFileSync(patch, Buffer.alloc(3));
  await host.start();
  assert.equal(host.getStatus().profileRecovery, State.Restored);
  assert.deepEqual(fs.readFileSync(patch), original);
  assertExternalPluginMarker(marker, 'restored profile');

  // An unreadable edit in a different layer has no matching known-good
  // replacement. The base host must skip it in both boot and settings forms.
  await host.stop();
  fs.unlinkSync(marker);
  const broken = '- id: [unfinished\n';
  fs.writeFileSync(homePatch, broken);
  await host.start();
  assert.equal(host.getStatus().profileRecovery, State.BaseConfig);
  assert(host.isBaseProfile() && (await host.pluginRecovery.status()).safe);
  assert.equal(fs.readFileSync(homePatch, 'utf8'), broken);
  assert(!fs.existsSync(marker), 'Base host imported user code');
  const client = host.getClient();
  const health = await client.callOps(DshOpsAction.Health);
  assert(health.ok && health.pluginsReady.approvalGuard && health.pluginsReady.modelBridge);
  const bound = await client.callOps(DshOpsAction.BindSessionContext, { sessionId, agentId: 'main' });
  assert.equal(bound.permissionPreset, DshPermissionPreset.ReadOnly);
  assert.equal((await client.getSessionProjections(sessionId))?.values?.title, '改'.repeat(26));
  const fresh = await client.createSession({ cwd });
  await verifySessionImages(host, fresh.sessionId);
  assert.equal(parseErrors.length, 0, 'A base-mode settings reader still loaded the damaged layer');

  await host.restart({ repairProfile: true });
  assert.equal(host.getStatus().profileRecovery, State.Defaults);
  assert(!host.isBaseProfile() && !fs.existsSync(homePatch));
  assert.deepEqual(fs.readFileSync(patch), original);
  assertExternalPluginMarker(marker, 'quick repair');
  await host.stop();
  const incompatible = '- id: webserver\n  config:\n    port: bad-port\n';
  fs.writeFileSync(patch, incompatible);
  await host.start();
  assert.equal(host.getStatus().profileRecovery, State.BasePlugin);
  assert.equal(fs.readFileSync(patch, 'utf8'), incompatible);
  await host.stop();
  const disabledGuard = '- id: lobster-approval-guard\n  disabled: true\n';
  fs.writeFileSync(patch, disabledGuard);
  await host.start();
  assert.equal(host.getStatus().profileRecovery, State.BasePlugin);
  assert((await host.getClient().callOps(DshOpsAction.Health)).pluginsReady.approvalGuard);
  assert.equal(fs.readFileSync(patch, 'utf8'), disabledGuard);
  await host.stop();
  fs.writeFileSync(patch, original);
  await host.start();
  assert(!host.isBaseProfile() && !host.getStatus().profileRecovery);
  assert(!phases.includes(DshHostPhase.Failed), 'Displayed a failed state during recovery');
  assert.deepEqual(fs.readFileSync(credentials), account);
  const profiles = path.dirname(profileDir);
  const leftovers = fs.readdirSync(profiles).filter(name => name.startsWith('lobsterai-base-'));
  assert.deepEqual(leftovers.map(name => fs.readdirSync(path.join(profiles, name))), []);
  log('Profile recovery, base-mode turns, history, permissions, credentials and normal restart passed.');
}

// Build the smallest realistic out-of-tree profile plugin: it is ESM, lives
// under the profile's own node_modules, and is enabled from cordis.patch.yml.
// Importing it writes a marker that records the Node switches/environment, so
// a passing HTTP probe cannot hide a loader that skipped the external row.
function prepareExternalPluginProfile(dshHome) {
  const profileDir = path.join(dshHome, 'profiles', 'lobsterai');
  const pluginDir = path.join(profileDir, 'node_modules', '@dsh-external', 'dsh-e2e-loader-probe');
  const markerPath = path.join(dshHome, 'e2e-external-plugin-loaded.json');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'lobsterai-dsh-profile',
        private: true,
        dependencies: { [E2E_EXTERNAL_PLUGIN_NAME]: '0.0.0-e2e' },
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
      },
      null,
      2
    )}\n`
  );
  fs.writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    `- insert:\n    - id: dsh-e2e-loader-probe\n      name: '${E2E_EXTERNAL_PLUGIN_NAME}'\n`
  );
  fs.writeFileSync(
    path.join(pluginDir, 'package.json'),
    `${JSON.stringify(
      {
        name: E2E_EXTERNAL_PLUGIN_NAME,
        version: '0.0.0-e2e',
        private: true,
        type: 'module',
        exports: './index.js',
      },
      null,
      2
    )}\n`
  );
  fs.writeFileSync(
    path.join(pluginDir, 'index.js'),
    `import { writeFileSync } from 'node:fs';\n\n` +
      `const markerPath = ${JSON.stringify(markerPath)};\n` +
      `writeFileSync(markerPath, JSON.stringify({\n` +
      `  plugin: '${E2E_EXTERNAL_PLUGIN_NAME}',\n` +
      `  execArgv: process.execArgv,\n` +
      `  electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,\n` +
      `}) + '\\n');\n\n` +
      `export function apply() {}\n`
  );
  return markerPath;
}

function assertExternalPluginMarker(markerPath, launcher) {
  if (!fs.existsSync(markerPath)) {
    fail(`${launcher} reached dsh readiness without importing ${E2E_EXTERNAL_PLUGIN_NAME}`);
  }
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch (error) {
    fail(`${launcher} wrote an invalid external-plugin marker: ${error.message}`);
  }
  if (marker.plugin !== E2E_EXTERNAL_PLUGIN_NAME) {
    fail(`${launcher} loaded the wrong external plugin: ${JSON.stringify(marker)}`);
  }
  if (!Array.isArray(marker.execArgv) || !marker.execArgv.includes('--expose-internals')) {
    fail(`${launcher} omitted --expose-internals: ${JSON.stringify(marker.execArgv)}`);
  }
  if (marker.electronRunAsNode !== '1') {
    fail(`${launcher} did not run Electron as Node: ${JSON.stringify(marker.electronRunAsNode)}`);
  }
  log(`   ${launcher} imported external ESM plugin with Electron Node mode`);
}

// The failure this covers: the picker spawns a child process that blocks inside
// the modal `Show`, and any breakage there (a missing worker file, a runtime
// that cannot load koffi, a child that is not run as Node) surfaces as an
// instant "worker exited before reporting a result" instead of a dialog.
async function assertNativeDirectoryPicker(client, runtimeDir) {
  const countPickerDialogs = createPickerDialogCounter(runtimeDir);
  const baseline = countPickerDialogs();
  log('   a folder dialog will appear for a few seconds — the test closes it');

  const controller = new AbortController();
  let settled = false;
  void client.call('directoryPicker/pick', {}, controller.signal).then(
    () => { settled = true; }, () => { settled = true; },
  );

  try {
    const deadline = Date.now() + 20_000;
    let whileOpen = countPickerDialogs();
    while (!settled && whileOpen === baseline && Date.now() < deadline) {
      await delay(250);
      whileOpen = countPickerDialogs();
    }
    if (settled) fail('The native directory picker exited before displaying a dialog');
    if (whileOpen !== baseline + 1) {
      fail(`expected one "${PICKER_DIALOG_TITLE}" window while the pick is pending, saw ${whileOpen} (baseline ${baseline})`);
    }
    log('   native folder dialog is open on the host display');
  } finally {
    controller.abort();
  }

  // Dropping the caller closes the dialog: the driver posts WM_CLOSE until the
  // worker unwinds. A dialog left behind would strand a modal window on screen.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await delay(1_000);
    if (countPickerDialogs() === baseline) {
      log('   abort closed the dialog and released the worker');
      return;
    }
  }
  fail('the folder dialog stayed open 10s after the caller aborted');
}

// This is a disposable manual diagnostic on a dedicated Windows runner.
async function heldDirectoryTest(persistent) {
  const { removeStoppedTestHome } = require('./dsh-remove-tree.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-lock-'));
  const home = path.join(tmp, 'first', 'dsh-profile');
  fs.mkdirSync(home, { recursive: true });
  const hold = spawn(process.execPath, ['-e', "process.stdin.once('data',()=>process.exit(0));setTimeout(()=>process.exit(2),15000);process.stdout.write('ready')"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, cwd: home, stdio: ['pipe','pipe','inherit'],
  });
  const gone = once(hold, 'exit');
  const release = () => { if (!hold.stdin.writableEnded) hold.stdin.end('release'); };
  try {
    await Promise.race([once(hold.stdout, 'data'), gone.then(()=>{throw Error('holder exited early')})]);
    const attempts = [];
    let err = null;
    const start = Date.now();
    try {
      await removeStoppedTestHome(tmp, {remove(dir) {
        try { removeTree(dir); attempts.push(['removed',Date.now()-start]); }
        catch(e) {
          attempts.push([e.code,e.syscall,Date.now()-start]);
          if (!persistent && attempts.length===1) release();
          throw e;
        }
      }});
    } catch(e) { err = e.code; }
    log('LOCK_TEST '+JSON.stringify({ persistent, attempts, err, exists:fs.existsSync(tmp) }));
    assert.equal(attempts[0][0], 'EBUSY');
    assert.equal(err, persistent ? 'EBUSY' : null);
    assert.equal(fs.existsSync(tmp), persistent);
    if (persistent) assert.equal(attempts.length,6);
  } finally {
    release();
    const [code]=await gone;
    assert.equal(code,0);
    await removeStoppedTestHome(tmp);
  }
}
async function probe(host, runtimeDir) {
  await heldDirectoryTest(false);
  await heldDirectoryTest(true);
  const { pickerObserver } = require('./verify-dsh-windows-picker.cjs');
  const observer = pickerObserver(runtimeDir);
  const file = path.join(runtimeDir, 'node_modules/@deepseek-ai/dsh-host-directory-picker-native/lib/index.js');
  const original = fs.readFileSync(file, 'utf8');
  assert(original.includes('koffi.proto("int __stdcall DshEnumThreadWndProc'));
  const results=[];
  async function trial(variant, poll, fresh) {
    if(!host.isReady()) await host.start();
    const before = observer.visiblePids();
    const controller = new AbortController();
    const owner=host.getStatus().pid;
    let settled=false;
    host.getClient().call('directoryPicker/pick', {}, controller.signal).then(()=>{settled=true},()=>{settled=true});
    let worker;
    try {
      const startOpen=Date.now();
      let pid;
      while(!pid && !settled && Date.now()-startOpen<20000) {
        await delay(poll);
        const added=[...observer.visiblePids()].filter(id=>!before.has(id));
        assert(added.length<=1);
        pid=added[0];
      }
      assert(pid&&!settled, 'No dialog');
      worker=observer.watch(pid);
      const start=Date.now();
      controller.abort();
      let hidden, exit, code;
      const check = () => {
        if(hidden==null && !observer.visiblePids().has(pid)) hidden=Date.now()-start;
        if(exit==null && (code=worker.exitCode())!==null) exit=Date.now()-start;
      };
      const budget=fresh?1000:5000;
      while (Date.now()-start<budget) {
        check();
        if(exit!=null && hidden!=null)break;
        await delay(10);
      }
      if(fresh)await delay(Math.max(0, budget-(Date.now()-start)));
      check();
      const liveAt1s=fresh ? exit==null : null;
      if(fresh)await host.stop();
      while((exit==null||hidden==null)&&Date.now()-start<8000){check(); await delay(10);}
      const row={variant,poll,fresh,owner,pid,open:start-startOpen,hidden,exit,code,liveAt1s};
      results.push(row);
      log('EARLY_PICKER '+JSON.stringify(row));
      assert(exit!=null && hidden!=null,'Orphaned window or process');
    } finally {
      controller.abort();
      worker?.close();
    }
  }
  try {
    for(const variant of ['baseline','fixed']) {
      if (variant==='fixed') {
        assert(!host.isReady());
        require('./probe-only-picker-patch.cjs').apply(runtimeDir);
        assert(fs.readFileSync(file,'utf8').includes('lobsterPickerEnumProc ??='));
      }
      for(const poll of [250,5,25,250,5,25,250,5]) await trial(variant,poll,true);
      for(const poll of [5,5,25,250,5]) await trial(variant,poll,false);
      await host.stop();
    }
    const fixed=results.filter(r=>r.variant==='fixed');
    log('EARLY_SUMMARY '+JSON.stringify({trials:results.length,maxFixed:Math.max(...fixed.map(r=>r.exit)),badFixed:fixed.filter(r=>r.code!==0||r.liveAt1s).length}));
    assert(fixed.every(r=>r.code===0 && !r.liveAt1s));
  } finally {
    await host.stop();
    fs.writeFileSync(file, original);
  }
}


async function main() {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 2 && args[0] === '--resources'), 'Usage: npm run dsh:e2e -- [--resources <directory>]');
  if (!process.versions.electron) {
    await step('compile desktop modules', 'npm', ['run', 'compile:electron']);
  }
  if (!args.length) {
    await step('build and activate the embedded runtime', 'npm', ['run', 'dsh:runtime:host']);
  } else if (!process.versions.electron) {
    // Packaged layouts store dsh-runtime inside app.asar, which requires
    // Electron's ASAR-patched fs module (ELECTRON_RUN_AS_NODE=1).
    const electron = electronRuntimeFor(args[1]);
    assert(fs.existsSync(electron), 'Electron executable missing from the selected application layout');
    await step('run packaged E2E inside Electron Node runtime', electron, [__filename, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    return;
  }
  const { verifyUserTerminal } = require('./verify-dsh-user-terminal.cjs');
  const { DshHostManager, resolveBundledDshPaths } = require('../dist-electron/main/libs/dsh/dshHostManager.js');
  const { resolveBundledPnpmEntry } = require('../dist-electron/main/libs/dsh/dshProfileManager.js');
  const { findOrphanedDshRuntimes, isDshWebCommand, parseProcessTable } = require('../dist-electron/main/libs/dshOrphanReaper.js');
  const { dshSessionTitle } = require('../dist-electron/main/libs/dsh/dshSessionTitle.js');
  const { DshOpsAction } = require('../dist-electron/shared/dshEngine/hostConstants.js');
  const layout = resolveBundledDshPaths({
    appRootDir: rootDir, isPackaged: Boolean(args.length), resourcesDir: args[1] && path.resolve(args[1]),
  });
  assert(layout.channelsBundleDir, 'Bundled IM service missing');
  assert.equal(require(path.join(layout.runtimeDir, 'package.json')).version, require('../package.json').dsh.version);
  const electron = electronRuntimeFor(args[1]);
  assert(fs.existsSync(electron), 'Electron executable missing from the selected application layout');
  const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const pnpmEntry = resolveBundledPnpmEntry(layout.runtimeDir);
  assert(pnpmEntry, 'Bundled pnpm entry missing from DSH runtime');
  const pnpmManifest = JSON.parse(fs.readFileSync(path.join(layout.runtimeDir, 'package-manager', 'pnpm', 'package.json'), 'utf8'));
  const pnpmRun = spawnSync(electron, [pnpmEntry, '--version'], {
    encoding: 'utf8', env: { ...childEnv, PATH: '' },
  });
  assert.equal(pnpmRun.status, 0, pnpmRun.stderr);
  assert.equal(pnpmRun.stdout.trim(), pnpmManifest.version);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-embedded-e2e-'));
  const hosts = [];
  let renamedSessionId;
  const before = countFiles(layout.runtimeDir);
  try {
    for (const name of ['first', 'second']) {
      const userDataDir = path.join(temp, name);
      const skillsDir = path.join(userDataDir, 'SKILLs');
      fs.mkdirSync(skillsDir, { recursive: true });
      const host = new DshHostManager({ ...layout, userDataDir, skillsDir, executablePath: electron, instanceId: name });
      hosts.push(host);
      const marker = prepareExternalPluginProfile(host.getStatus().dshHomeDir);
      const patch = path.join(host.getStatus().profileDir, 'cordis.patch.yml');
      const initialPatch = fs.readFileSync(patch);
      const initialMtime = fs.statSync(patch, { bigint: true }).mtimeNs;
      const credentials = path.join(host.getStatus().dshHomeDir, '.credentials.yaml');
      if (name === 'second') {
        fs.writeFileSync(credentials, 'E2E_REFERENCE: preserved\n', { mode: 0o600 });
        fs.writeFileSync(credentials + '.lock', '', { flag: 'wx', mode: 0o600 });
        const old = new Date(Date.now() - 60_000);
        fs.utimesSync(credentials + '.lock', old, old);
      }
      await startIsolatedHost(host, marker);
      if (name === 'second') {
        assert(fs.readFileSync(credentials, 'utf8').includes('E2E_REFERENCE: preserved'), 'Legacy reference lost');
        assert(!fs.existsSync(credentials + '.lock'), 'Credential migration left its lock');
      }
      assertExternalPluginMarker(marker, name);
      const client = host.getClient();
      const health = await client.callOps(DshOpsAction.Health);
      assert.equal(health.ok, true);
      for (const plugin of ['modelBridge', 'webSearchBridge', 'personaScope', 'hostTools', 'toolDisclosure', 'approvalGuard', 'opsRpc']) {
        assert.equal(health.pluginsReady?.[plugin], true, plugin);
      }
      const created = await client.createSession({ cwd: userDataDir });
      assert(created.sessionId);
      await client.getSessionProjections(created.sessionId);
      assert(Array.isArray((await client.getModelCatalog()).groups));
      await host.syncSkillsPolicy({ skillsDir, enabledIds: null });
      // Exercise the actual runtime limit and sanitizer, including older raw bindings.
      const desktopTitle = name === 'first' ? '测'.repeat(40) : '\u200b';
      await host.bindSessionContext({
        sessionId: created.sessionId, coworkSessionId: name, agentId: 'main',
        sessionTitle: { desktopTitle },
      });
      await verifySessionImages(host, created.sessionId);
      assert.deepEqual(fs.readFileSync(patch), initialPatch, 'Session model selection changed the profile');
      assert.equal(fs.statSync(patch, { bigint: true }).mtimeNs, initialMtime, 'A session turn rewrote the profile');
      if (name === 'first') {
        await verifyUserTerminal(client, created.sessionId);
        log('User terminal input, resize, reattachment, idle retention, exit and cleanup passed.');
        const nativeTitle = (await client.getSessionProjections(created.sessionId))?.values?.title;
        assert.equal(nativeTitle, '测'.repeat(26));
        assert.equal(nativeTitle, dshSessionTitle(desktopTitle));
        const receipt = await client.renameSession(created.sessionId, '改'.repeat(40));
        renamedSessionId = created.sessionId;
        const history = await client.getSessionEvents(created.sessionId, { maxMessages: 5 });
        const renameEvent = history.records.map(record => record.event).find(event => event.seq === receipt.seq);
        assert.equal(renameEvent?.type, 'session/title');
        assert.equal(renameEvent.data.title, '改'.repeat(26));
        log('Image history, long title and durable rename receipt verified.');
      } else {
        assert((await client.getSessionProjections(created.sessionId))?.values?.title);
        log('Turns completed after binding an invisible historical title.');
      }
    }
    assert.notEqual(hosts[0].getStatus().pid, hosts[1].getStatus().pid);
    if (process.platform !== 'win32') {
      const pids = hosts.map(host => host.getStatus().pid);
      const table = parseProcessTable(execFileSync('ps', ['-ww', '-o', 'pid=,ppid=,command=', '-p', [process.pid, ...pids].join(',')], { encoding: 'utf8' }));
      for (const pid of pids) {
        const child = table.find(row => row.pid === pid);
        assert(child && child.ppid === process.pid && isDshWebCommand(child.command, electron), 'Missing live Electron child in process table');
      }
      assert.equal(findOrphanedDshRuntimes(table, electron).length, 0, 'An owned embedded host was selected for termination');
    }
    await hosts[1].stop();
    await verifyCredentialRecovery(hosts[1]);
    assert.equal((await hosts[0].getClient().callOps(DshOpsAction.Health)).ok, true);
    // Simulate an upgrade with only the durable history and no projection
    // cache. Reading the list must recover the title without opening an agent.
    const first = hosts[0];
    const cacheDir = path.join(first.getStatus().dshHomeDir, 'storages', 'session_projcache', 'sessions');
    await first.stop();
    fs.renameSync(cacheDir, path.join(temp, 'old-projections'));
    await first.start();
    const cwd = path.join(temp, 'first');
    await first.syncAgents([{ id: 'main', name: 'main', enabled: true }], [cwd], [{ sessionId: renamedSessionId, cwd }]);
    const cold = (await first.getClient().listSessions()).items.find(row => row.sessionId === renamedSessionId);
    assert.equal(cold?.agentAvailable, false);
    assert.equal(cold?.projections?.values?.title, '改'.repeat(26));
    assert.equal(cold?.projections?.values?.sessionListMetadata?.blank, false);
    log('Recovered cold session title and list metadata without activating an agent.');
    await verifyBundleRecovery(first, cwd, renamedSessionId);
    await verifyProfileRecovery(first, renamedSessionId, cwd);
    if (process.platform === 'win32') {
      await step('bundled Git with no system Git', electron, [path.join(__dirname, 'verify-dsh-git-install.cjs'), layout.runtimeDir], { env: childEnv });
      await step('native picker paths', electron, [path.join(__dirname, 'verify-dsh-picker-path-read.cjs'), layout.runtimeDir], { env: childEnv });
      await probe(hosts[0], layout.runtimeDir);
    }
  } finally {
    try { await Promise.all(hosts.map(host => host.stop())); } finally { removeTree(temp); }
  }
  assert.equal(countFiles(layout.runtimeDir), before, 'Removing isolated profiles modified the runtime');
  await step('link-safe profile cleanup', electron, [path.join(__dirname, 'verify-dsh-remove-tree.cjs')], { env: childEnv });
  log('Embedded Electron hosts, authenticated RPC, profile isolation and cleanup passed.');
}

main().catch(error => {
  console.error(`${LOG_TAG} ${String(error.message).replace(/([?&]token=)[^&\s]+/g, '$1[redacted]')}`);
  process.exitCode = 1;
});
