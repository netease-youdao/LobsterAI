const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const sqlite = require('better-sqlite3');
const { _electron } = require('playwright-core');
const { modelId } = require('./model.cjs');

const root = path.resolve(__dirname, '../..');
const plugins = ['@zseven-w/dsh-openpencil', '@zseven-w/dsh-game-studio', 'dsh-context', 'dsh-guizang-design'];

async function until(action, description, timeout = 30_000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    const result = await action();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + description);
}

function createProfile(model, pluginSource, requested = plugins, withSamples = requested === plugins) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workbench-'));
  const cwd = path.join(dir, 'project');
  fs.mkdirSync(cwd);
  const dbPath = path.join(dir, 'lobsterai.sqlite');
  const db = sqlite(dbPath);
  const option = { id: modelId, name: 'Workbench Local', contextWindow: 128000, supportsImage: false, supportsThinking: false };
  try {
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    db.exec('CREATE TABLE cowork_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    db.prepare('INSERT INTO cowork_config VALUES(?,?,?)').run('workingDirectory', cwd, Date.now());
    const write = db.prepare('INSERT INTO kv VALUES(?,?,?)');
    const { DesktopCompanionStoreKey } = require('../../dist-electron/shared/desktopCompanion/constants.js');
    const settings = {
      // Never monitor system-wide selections from a disposable test profile.
      // The task composer and recent task cards remain available.
      [DesktopCompanionStoreKey.Preferences]: { selectionToolbar: false },
      privacy_agreed: true, auth_access_policy: 'legacy_optional', auto_launch_initialized: true, auto_launch_enabled: false,
      app_window_state: { x: 60, y: 30, width: 1280, height: 800, isMaximized: false },
      app_config: {
        app: { testMode: true },
        language: 'zh', language_initialized: true, usageAnalyticsEnabled: false, useSystemProxy: false, theme: 'light',
        model: { defaultModel: modelId, defaultModelProvider: 'openai',
          availableModels: [{ ...option, provider: 'openai', providerId: 'openai' }] },
        providers: {
          openai: { enabled: true, apiKey: 'workbench-test-only', baseUrl: model.url + '/v1', apiFormat: 'openai', models: [option] },
        },
      },
    };
    for (const [key, value] of Object.entries(settings)) write.run(key, JSON.stringify(value), Date.now());
  } finally {
    db.close();
  }
  const profile = path.join(dir, 'dsh-profile', 'profiles', 'lobsterai');
  const versions = {};
  const versionExemptions = {};
  if (pluginSource) {
    assert(path.isAbsolute(pluginSource));
    const modules = path.join(pluginSource, 'node_modules');
    for (const name of requested) {
      const manifest = JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8'));
      assert.equal(manifest.name, name);
      versions[name] = manifest.version;
    }
    fs.mkdirSync(profile, { recursive: true });
    // Only copy installed code into the new profile, never account files, credentials or the live patch.
    fs.cpSync(modules, path.join(profile, 'node_modules'), {
      recursive: true, verbatimSymlinks: true,
      filter: item => item !== path.join(modules, '@lobsterai'),
    });
    const samples = process.env.WORKBENCH_SAMPLES;
    if (samples && withSamples) {
      for (const name of ['deep-view', 'dsh-zh-slash']) {
        const source = path.join(samples, name, 'package');
        const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
        assert.equal(manifest.name, name);
        versions[name] = manifest.version;
        fs.cpSync(source, path.join(profile, 'node_modules', name), { recursive: true });
      }
    }
    fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({
      name: 'lobsterai-dsh-profile', type: 'module', private: true, dependencies: versions,
      dsh: { profile: { bundles: Object.keys(versions) } },
    }));
    // Test the legacy fixture in a disposable profile only. Production and all
    // other versions keep the Host's normal compatibility checks.
    if (requested === plugins && process.env.WORKBENCH_TEST_GUIZANG_RC2 === '1') {
      assert.equal(versions['dsh-guizang-design'], '0.1.4');
      const runtime = require('../../package.json').dsh.version;
      assert.equal(runtime, '0.4.0-rc.2');
      versionExemptions['dsh-guizang-design@0.1.4'] = [runtime];
      fs.writeFileSync(path.join(profile, 'compatibility.json'), JSON.stringify(versionExemptions),
        { flag: 'wx', mode: 0o600 });
    }
  }
  return { dir, cwd, profile, versions, versionExemptions, dbPath };
}

// Exercise a change in main-process availability without a product toggle.
// This affects only the Electron child running the disposable test profile.
async function setEmergencyDisabled({ app, page, native }, disabled) {
  const { DshHostIpc } = require('../../dist-electron/shared/dshEngine/hostConstants.js');
  await app.evaluate(({ app, BrowserWindow }, { url, channel, disabled }) => {
    if (app.getPath('userData') !== process.env.LOBSTERAI_DEV_USER_DATA_DIR) throw new Error('Unexpected test profile');
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    process.env.LOBSTERAI_WORKBENCH_DISABLE = disabled ? '1' : '0';
    owner.webContents.send(channel);
  }, { url: page.url(), channel: DshHostIpc.ConnectionChanged, disabled });
  if (disabled) await until(() => !native(), 'preview released on emergency stop');
}

// The Host requests a free loopback port at launch. For example, 51750 is
// a different origin from Vite on 5175, even though their URLs share a prefix.
function findWorkbenchPage(pages, mainOrigin) {
  return pages.find(page => {
    const url = URL.parse(page.url());
    // Retained session tabs share the Host origin but never own the workbench.
    const params = new URLSearchParams(url?.hash.slice(1));
    if (params.get('lobster-embed') === '1' && params.get('panelKind') === 'session-view') return false;
    return url?.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== ''
      && !url.username && !url.password && url.origin !== mainOrigin;
  });
}

function isWindowsFixture() {
  return process.platform === 'win32' && !!process.env.WORKBENCH_CI_SHARD;
}

// The Windows runner can clamp a restored 1280x800 window to 976x720.
// Resize the actual Electron content before probing either client's layout.
// This leaves the narrow-window and splitter interactions in the suites intact.
async function sizeWindowsFixture(app, page) {
  if (!isWindowsFixture()) return;
  const win = await app.browserWindow(page);
  try {
    await win.evaluate(window => window.setContentSize(1280, 800));
  } finally {
    await win.dispose();
  }
  await until(() => page.evaluate(() => innerWidth === 1280 && innerHeight === 800),
    'Windows workbench viewport at 1280x800');
}

async function assertRendererSandbox(app, page) {
  const win = await app.browserWindow(page);
  try {
    const result = await app.evaluate(({ app }, window) => {
      const pid = window.webContents.getOSProcessId();
      return {
        disabled: app.commandLine.hasSwitch('no-sandbox'),
        sandboxed: app.getAppMetrics().find(metric => metric.pid === pid)?.sandboxed,
      };
    }, win);
    assert.equal(result.disabled, false, 'Electron started with --no-sandbox');
    // Electron exposes OS sandbox status on Windows and macOS.
    if (process.platform === 'win32' || process.platform === 'darwin') {
      assert.equal(result.sandboxed, true, 'Main renderer has no OS sandbox');
    }
  } finally {
    await win.dispose();
  }
}

async function launch(profile, model, options = {}) {
  const port = Number(process.env.WORKBENCH_VITE_PORT || 5175);
  const origin = 'http://127.0.0.1:' + port;
  const started = performance.now();
  const fixtures = require('./catalogs.cjs').prepareCatalogs(model);
  const env = {
    ...process.env, NODE_ENV: 'development', ELECTRON_START_URL: origin,
    LOBSTERAI_DEV_USER_DATA_DIR: profile.dir, LOBSTER_SERVER_BASE_URL: model.url,
    LOBSTERAI_WORKBENCH_E2E: '1', KEYFROM: 'dsh_e2e',
    WORKBENCH_LOCAL_ROUTES: JSON.stringify(fixtures.routes),
    LOBSTERAI_DSH_CUA: '0',
    LOBSTERAI_WORKBENCH_DISABLE: options.disabled ? '1' : '0',
  };
  if (options.cua) delete env.LOBSTERAI_DSH_CUA;
  delete env.WORKBENCH_HISTORY;
  delete env.WORKBENCH_ISOLATION_READY;
  const app = await _electron.launch({
    executablePath: require('electron'), env, timeout: 60_000,
    // Playwright otherwise injects --no-sandbox on Linux.
    chromiumSandbox: true,
    args: ['-r', require.resolve('./isolate.cjs'), root, '--lang=zh-CN',
      // At 200% Windows scaling, setContentSize(1280, 800) can yield 1279 CSS pixels.
      ...(isWindowsFixture() ? ['--force-device-scale-factor=1'] : []),
      '--host-resolver-rules=MAP api-overmind.youdao.com ~NOTFOUND'],
  });
  const errors = [];
  const pages = () => app.context().pages();
  const native = () => findWorkbenchPage(pages(), origin);
  const child = app.process();
  const shutdown = async () => {
    if (child.exitCode === null && child.signalCode === null && pages().length) {
      await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50); }).catch(() => {});
      const closed = await until(async () => {
        const dialog = pages().find(p => p.url().startsWith('data:'));
        const exit = dialog?.getByRole('button', { name: /^(退出|确认退出|仍然退出|直接退出|退出应用|继续退出|Quit)$/ });
        if (exit && await exit.count()) await exit.first().click({ timeout: 1500 }).catch(() => {});
        return child.exitCode !== null || child.signalCode !== null;
      }, 'Electron shutdown', 12_000).catch(() => false);
      if (!closed) await app.close();
    }
    const blocked = path.join(profile.dir, 'blocked-overmind');
    if (fs.existsSync(blocked)) throw new Error('Blocked Overmind request: ' + fs.readFileSync(blocked, 'utf8'));
  };
  try {
    app.context().on('page', p => {
      p.on('pageerror', error => errors.push(error.message.substring(0, 180)));
      p.on('crash', () => errors.push('Renderer exited'));
    });
    const actual = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(fs.realpathSync(actual), fs.realpathSync(profile.dir));
    assert.equal(await app.evaluate(() => process.env.WORKBENCH_ISOLATION_READY), '1');
    const verifyCatalogs = await fixtures.attach(app);
    const catalogs = options.catalogs ? verifyCatalogs : null;
    const page = await until(() => pages().find(p => p.url().startsWith(origin + '/')), 'main window');
    page.setDefaultTimeout(10_000);
    const input = () => page.locator('[contenteditable=true]:visible,textarea:visible').last();
    await input().waitFor({ timeout: 50_000 });
    const timeToInput = Math.round(performance.now() - started);
    await assertRendererSandbox(app, page);
    await sizeWindowsFixture(app, page);
    // Rewriting the same directory can wait for Host startup, masking a
    // handoff while the user is already typing into restored history.
    if (!options.reuseWorkingDirectory) {
      const config = await page.evaluate(workingDirectory => window.electron.cowork.setConfig({ workingDirectory }), profile.cwd);
      assert.notEqual(config?.success, false);
    }
    const send = async text => {
      await input().fill(text);
      await input().press('Enter');
    };
    const rows = (query, ...args) => {
      const db = sqlite(profile.dbPath, { readonly: true });
      try {
        return db.prepare(query).all(...args);
      } finally {
        db.close();
      }
    };
    return { app, page, input, native, pages, errors, send, rows, timeToInput, shutdown, catalogs };
  } catch (error) {
    await shutdown();
    throw error;
  }
}

async function referenceClient({ app, page }, title) {
  const url = await page.evaluate(async () => (await window.electron.dshHost.getStatus()).authenticatedWebUrl);
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  const id = await app.evaluate(async ({ BrowserWindow }, location) => {
    const win = new BrowserWindow({
      show: false, width: 1280, height: 800, webPreferences: {
        partition: 'workbench-reference', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.session.setPermissionRequestHandler((_wc, _name, callback) => callback(false));
    await win.loadURL(location);
    return win.id;
  }, url);
  const close = () => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  try {
    // An unrelated window may finish loading first during a cold start.
    // Only accept the BrowserWindow created above, even on a shared Host.
    const client = await until(async () => {
      for (const candidate of app.windows()) {
        if (!candidate.url().startsWith(target.origin + '/')) continue;
        const win = await app.browserWindow(candidate);
        const matches = await win.evaluate((window, id) => window?.id === id, id).finally(() => win.dispose());
        if (matches) return candidate;
      }
    }, 'DSH reference window', 15_000);
    client.setDefaultTimeout(12_000);
    await sizeWindowsFixture(app, client);
    // On a fresh profile the preview notice makes the session tree inert.
    const item = client.getByRole('treeitem', { name: title }).first();
    const notice = client.getByRole('dialog', { name: '预览版说明' })
      .getByRole('button', { name: '继续', exact: true });
    await notice.or(item).first().waitFor();
    if (await notice.isVisible()) await notice.click();
    await item.click();
    await client.getByRole('tab', { name: '对话' }).waitFor();
    return { client, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { until, createProfile, launch, referenceClient, setEmergencyDisabled, findWorkbenchPage };
