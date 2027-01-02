// npm run dsh:workbench:e2e against a running local renderer (npm run dev).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startModel } = require('./model.cjs');
const { createProfile, launch } = require('./desktop.cjs');
const { verifyPlugins, verifyRestart } = require('./plugins.cjs');
const { verifySessions } = require('./sessions.cjs');
const { verifyLifecycle } = require('./lifecycle.cjs');
const { verifyPerformance } = require('./performance.cjs');
const { verifyWord } = require('./office.cjs');
const { verifyOffice } = require('./office-live.cjs');
const { verifyOfficeConflicts, verifyRestoredOffice } = require('./office-recovery.cjs');
const { verifyPanels } = require('./panels.cjs');
const { verifyRollback, seedLegacyPreference, verifyDisabledBuild, verifyReenabled } = require('./rollback.cjs');
const { verifyCua } = require('./cua.cjs');
const { verifyCompanion } = require('./companion.cjs');
const { verifyViews } = require('./views.cjs');
const { verifyBusiness, verifyReceipt } = require('./business.cjs');
const { verifyRecovery, verifyHistory } = require('./recovery.cjs');
const { verifyBoundaries, seedHistory, verifyDisabled, verifyEnabled } = require('./boundaries.cjs');

async function main() {
  // Most existing suites intentionally exercise the legacy full-page WebUI.
  // Native chat and Computer Use must exercise the actual product default.
  const nativeChat = process.argv[2] === 'native-chat';
  if (!nativeChat && !['cua', 'schedule', 'full', 'ci'].includes(process.argv[2])) {
    process.env.LOBSTERAI_DSH_CHAT ??= 'webui';
  }
  if (process.argv[2] === 'home-tools') return require('./home-tools.cjs').run();
  if (process.argv[2] === 'artifact-guide') return require('./artifact-guide.cjs').run();
  if (process.argv[2] === 'artifact-history') return require('./artifact-history.cjs').run();
  if (process.argv[2] === 'unified-artifact-history') return require('./unified-artifact.cjs').runHistory();
  if (process.argv[2] === 'unified-artifact') return require('./unified-artifact.cjs').run();
  if (process.argv[2] === 'compare') {
    assert.equal(process.argv.length, 5, 'compare <earlier full directory> <later full directory>');
    return require('./compare.cjs').assess(process.argv[3], process.argv[4]);
  }
  if (process.argv[2] === 'ci') {
    const port = Number(process.env.WORKBENCH_VITE_PORT || 5175);
    assert(Number.isInteger(port) && port > 0 && port < 65536);
    // Follow the desktop entrypoint so a new preload or worker cannot arrive
    // after Electron starts on a clean runner.
    const files = require('../../package.json').scripts['wait:electron:dev'].split(/\s+/)
      .filter(file => file.startsWith('dist-electron/'));
    assert(files.includes('dist-electron/dshWorkbenchPreload.js'));
    // In Actions, wait for all Vite writeBundle hooks as well as the files.
    // Local runs may attach to an existing dev server.
    const ready = process.env.WORKBENCH_BUILD_READY;
    if (process.env.GITHUB_ACTIONS) assert(ready, 'Missing workbench build signal');
    if (ready) files.push(ready);
    await require('wait-on')({
      resources: ['http-get://127.0.0.1:' + port + '/', ...files],
      timeout: 180_000, httpTimeout: 5000, simultaneous: 1, proxy: false,
    });
    return require('./full.cjs').full({ ci: true });
  }
  if (process.argv[2] === 'full') return require('./full.cjs').full();
  const runtime = require('../../vendor/dsh-runtime/current/package.json').version;
  assert.equal(runtime, require('../../package.json').dsh.version);
  const dir = path.resolve('output/playwright/workbench-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const model = await startModel();
  const report = { platform: process.platform, arch: process.arch, runtime, results: [], blocked: [] };
  const write = () => fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const capture = async (page, name, guest) => {
    const shot = await page.screenshot({ path: path.join(dir, name + '.png'), scale: 'css', timeout: 5000 });
    if (page === desktop?.native() && name !== 'failure-native') {
      return captureWindow(desktop, shot, path.join(dir, name + '-window.png'));
    } else if (guest) {
      // On HiDPI displays Chromium's parent screenshot can scale a webview
      // independently of the page. Also preserve the guest's own surface.
      const guestImage = await desktop.app.evaluate(async ({ webContents }, id) => {
        const image = await webContents.fromId(id).capturePage();
        return image.toPNG().toString('base64');
      }, guest);
      fs.writeFileSync(path.join(dir, name + '-guest.png'), Buffer.from(guestImage, 'base64'));
    }
    return shot;
  };
  const step = async (name, verify) => {
    const started = performance.now();
    const row = { name, passed: false };
    report.results.push(row);
    console.log('>', name);
    try {
      row.data = await verify();
      row.passed = true;
    } finally {
      row.ms = Math.round(performance.now() - started);
      write();
    }
  };
  let desktop;
  let profile;
  try {
    console.log('Evidence', dir);
    const only = process.argv[2];
    // The package manager needs a fresh store for its install/update fixture.
    // A copied node_modules still points at the source profile's pnpm store.
    const betterSidebar = only === 'better-sidebar';
    const catalog = only === 'plugin-catalog';
    if (catalog) assert(process.env.WORKBENCH_PLUGIN_SOURCE, 'Provide plugin samples in WORKBENCH_PLUGIN_SOURCE');
    if (betterSidebar) assert(process.env.WORKBENCH_PLUGIN_SOURCE, 'Provide Better Sidebar in WORKBENCH_PLUGIN_SOURCE');
    profile = createProfile(model, only === 'lifecycle' ? undefined : process.env.WORKBENCH_PLUGIN_SOURCE,
      nativeChat ? ['dsh-context', '@zseven-w/dsh-game-studio', '@zseven-w/dsh-openpencil']
        : catalog ? ['dsh-grind', 'dsh-context', '@zseven-w/dsh-game-studio', '@zseven-w/dsh-openpencil']
        : betterSidebar ? ['dsh-better-sidebar'] : undefined, nativeChat || (!catalog && !betterSidebar));
    if (nativeChat && !profile.versions['dsh-context']) require('./native-chat.cjs').seedLegacySessionViews(profile);
    report.plugins = profile.versions;
    report.versionExemptions = profile.versionExemptions;
    const billing = only === 'plan' || only === 'byok';
    if (billing || only === 'accounts') {
      require('./accounts.cjs').prepareAccounts(profile, model);
      require('./ledger.cjs').observeLedger(model);
    }
    if (only === 'media') require('./media.cjs').prepareMedia(profile, model);
    if (only === 'advanced-settings') require('./advanced-settings.cjs').prepareModels(profile);
    if (only === 'appearance') await require('./appearance.cjs').prepareSkin(profile);
    const firstSend = only === 'first-send';
    const standard = only?.endsWith('-original') === true || only === 'history-pages' || firstSend;
    desktop = await launch(profile, model, {
      disabled: standard, cua: only === 'cua', reuseWorkingDirectory: only === 'work-details',
      catalogs: ['panels', 'panels-original', 'delivery'].includes(only),
    });
    report.startupMs = desktop.timeToInput;
    const context = () => ({ desktop, profile, model, step, capture, blocked: report.blocked });
    const relaunch = async (prepare, options = {}) => {
      assert.deepEqual(desktop.errors, []);
      await desktop.shutdown();
      if (prepare) prepare(profile);
      desktop = await launch(profile, model, options);
      return desktop;
    };
    if (nativeChat) await require('./native-chat.cjs').verifyNativeChat({ ...context(), relaunch });
    if (betterSidebar) await require('./better-sidebar.cjs').verifyBetterSidebar(context());
    if (only === 'appearance') await require('./appearance.cjs').verifyAppearance(context());
    if (only === 'artifact-formats') await require('./artifact-formats.cjs').verifyFormats(context());
    if (only === 'documents') await require('./documents.cjs').verifyDocuments(context());
    if (only === 'media') await require('./media.cjs').verifyMedia(context());
    else if (only === 'delivery') await require('./delivery.cjs').verifyDelivery(context());
    if (only === 'lifecycle') await verifyLifecycle(context());
    if (only === 'advanced-settings') await require('./advanced-settings.cjs').verifyAdvancedSettings({ ...context(), relaunch });
    if (only === 'cua') await verifyCua({
      ...context(), recordFailure: details => { report.counterFailure = details; },
    });
    if (only === 'cua') await require('./cua-settings.cjs').verifyToggle({ ...context(), relaunch });
    if (only === 'companion') await verifyCompanion(context());
    if (only === 'rollback') {
      await verifyRollback(context());
      await relaunch(seedLegacyPreference, { disabled: true });
      await verifyDisabledBuild(context());
      await relaunch(null, {});
      await verifyReenabled(context());
    }
    if (catalog) {
      await require('./plugin-catalog.cjs').verifyCatalog(context());
      await relaunch();
    }
    if (!only || only === 'plugins' || only === 'views' || catalog) {
      await verifyPlugins(context());
      assert.deepEqual(desktop.errors, []);
      await desktop.shutdown();
      desktop = await launch(profile, model);
      await verifyRestart(context());
      assert.deepEqual(desktop.errors, []);
      if (only === 'views') await verifyViews(context());
    }
    if (!only || only === 'sessions') {
      if (!only) await relaunch();
      await verifySessions(context());
    }
    if (!only || only === 'business' || billing) {
      if (!only) await relaunch();
      const choices = billing && await require('./billing.cjs').verifyChoices(context(), only);
      await verifyBusiness(context());
      await relaunch();
      await verifyReceipt(context());
      if (billing) await require('./billing.cjs').verifyLedger(context(), only, choices);
    }
    if (only === 'accounts') await require('./accounts.cjs').verifyAccounts(context(), relaunch);
    if (!only || only === 'recovery') {
      if (!only) await relaunch();
      await verifyRecovery(context(), relaunch);
      await relaunch();
      await verifyHistory(context());
    }
    if (!only || only === 'boundaries') {
      if (!only) await relaunch();
      await verifyBoundaries(context());
      await relaunch(seedHistory);
      await verifyDisabled(context());
      await relaunch();
      await verifyEnabled(context());
    }
    if (only === 'daily') {
      const daily = require('./daily.cjs');
      await relaunch(daily.seedHistory);
      await daily.verifyDaily(context());
    }
    if (only === 'soak') {
      assert(profile.versions['@zseven-w/dsh-openpencil'], 'Set WORKBENCH_PLUGIN_SOURCE to exercise the canvas');
      await verifyPlugins(context());
      await relaunch();
      await require('./soak.cjs').verifySoak(context());
    }
    if (only === 'stability') {
      const stability = require('./stability.cjs');
      await stability.verifyStability(context());
      await relaunch(null, { reuseWorkingDirectory: true });
      await stability.verifyStartupComposition(context());
    }
    if (only === 'conversation' || only === 'conversation-original') {
      await require('./conversation.cjs').verifyConversation(context(), !standard);
    }
    if (only === 'work-details') await require('./work-details.cjs').verifyWorkDetails(context(), relaunch);
    if (only === 'schedule') await require('./schedule.cjs').verifySchedule(context(), relaunch);
    if (only === 'todos') await require('./todos.cjs').verifyTodos(context(), relaunch);
    if (firstSend) await require('./history-pages.cjs').verifyFirstSend(context(), relaunch);
    if (only === 'history-recovery') await require('./history-recovery.cjs').verifyHistoryRecovery(context(), relaunch);
    if (only === 'history-pages') {
      const pages = require('./history-pages.cjs');
      await step('A9 · 核对两条八轮长会话与十六轮短答落库', () => pages.preparePages(context()));
      await relaunch(null, { reuseWorkingDirectory: true });
      await pages.verifyPages(context());
    }
    if (only === 'performance') await verifyPerformance(context());
    if (only === 'office' || only === 'office-original') await verifyOffice(context(), !standard);
    if (only === 'panels' || only === 'panels-original') await verifyPanels(context(), !standard);
    if (only === 'office-recovery') {
      await verifyOfficeConflicts(context());
      await relaunch(null, {});
      await verifyRestoredOffice(context());
    }
    if (!only || only === 'word') {
      if (!only) await relaunch();
      await verifyWord(context());
    }
    if (desktop.catalogs) report.catalogs = desktop.catalogs(only !== 'delivery');
    assert(report.results.length, 'Unknown suite');
    assert.deepEqual(desktop.errors, []);
    console.log('Passed', report.results.length);
    if (report.blocked.length) {
      console.log('Blocked', ...report.blocked);
      process.exitCode = 2;
    }
  } catch (error) {
    if (desktop) {
      if (model.ledger) report.requests = model.ledger.entries;
      report.failure = await desktop.page.evaluate(async () => {
        const host = window.electron.dshHost;
        const status = await host.getStatus();
        const prefs = await host.workbench.preferences();
        // Keep only the port relationship. The launch URL can contain credentials.
        const target = URL.parse(status.authenticatedWebUrl || '');
        return {
          hostPortSharesPrefix: target?.hostname === location.hostname && target.port !== location.port
            && target.port.startsWith(location.port),
          phase: status.phase, runtime: status.runtimeVersion, enabled: !!prefs,
          exitVisible: !!document.querySelector('[aria-label="切回现版"]'),
          eligible: !!document.querySelector('[data-workbench-composer]'),
          mounted: document.querySelector('[data-workbench-transcript]')?.inert,
        };
      }).catch(() => ({ pageUnavailable: true }));
      const client = desktop.native();
      report.failure.clientDetected = !!client;
      if (client) {
        report.failure.history = await client.evaluate(() => {
          const scroll = document.querySelector('[data-conversation-scroll]');
          return scroll && {
            height: scroll.clientHeight, content: scroll.scrollHeight, top: scroll.scrollTop,
            following: !!scroll.querySelector('[data-chat-following-tail]'),
            history: scroll.querySelector('[data-chat-history]')?.getAttribute('data-chat-history'),
            questions: scroll.querySelectorAll('[data-chat-flow-kind="user"]').length,
          };
        }).catch(() => null);
      }
      await capture(desktop.page, 'failure').catch(() => {});
      if (client) await capture(client, 'failure-native').catch(() => {});
      // A DSH screenshot contains the placeholder underneath native content.
      // Save each trusted document surface to diagnose the actual failed view.
      const surfaces = desktop.pages().filter(p => /\/(?:artifact-surface|word-panel)\.html(?:[?#]|$)/.test(p.url()));
      for (const [index, guest] of surfaces.entries()) {
        await capture(guest, 'failure-surface-' + index).catch(() => {});
      }
    }
    throw error;
  } finally {
    report.model = { calls: model.calls.length, cancelled: model.calls.filter(call => call.cancelled).length };
    write();
    try {
      await desktop?.shutdown();
    } finally {
      model.close();
    }
    if (profile && !fs.existsSync(path.join(profile.dir, 'SingletonLock'))) {
      fs.rmSync(profile.dir, { recursive: true, force: true, maxRetries: 2 });
    }
  }
}

// Chromium screenshots cover one WebContents. Combine the two original
// surfaces at Electron's actual bounds, retaining the client image separately.
async function captureWindow({ page, app, native }, child, filename) {
  const bounds = await app.evaluate(({ BrowserWindow }, urls) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === urls.main);
    const view = window?.contentView.children.find(v => v.getVisible() && v.webContents?.getURL() === urls.child);
    return view?.getBounds();
  }, { main: page.url(), child: native().url() });
  if (!bounds) return;
  const word = await app.evaluate(async ({ BrowserWindow }, url) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    const editor = owner?.contentView.children.find(view => view.getVisible()
      && view.webContents?.getURL().endsWith('/word-panel.html'));
    if (!editor) return null;
    const image = await editor.webContents.capturePage();
    return { bounds: editor.getBounds(), data: image.toPNG().toString('base64') };
  }, page.url());
  const main = await page.screenshot({ scale: 'css', timeout: 5000 });
  const png = await page.evaluate(async ({ main, child, bounds, word }) => {
    const read = async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      return image;
    };
    const host = await read(main);
    const canvas = document.createElement('canvas');
    canvas.width = host.width;
    canvas.height = host.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(host, 0, 0);
    ctx.drawImage(await read(child), bounds.x, bounds.y, bounds.width, bounds.height);
    if (word) {
      const { x, y, width, height } = word.bounds;
      ctx.drawImage(await read(word.data), x, y, width, height);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, { main: main.toString('base64'), child: child.toString('base64'), bounds, word });
  const image = Buffer.from(png, 'base64');
  fs.writeFileSync(filename, image);
  return image;
}

main().catch(error => {
  const message = String(error.stack || error).replace(/https?:\/\/\S+/g, '[URL]').slice(0, 1000);
  console.error(message);
  process.exitCode = 1;
});
