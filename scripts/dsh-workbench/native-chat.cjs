const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkHomeTools, showGuide } = require('./artifact-ui.cjs');
const { until } = require('./desktop.cjs');
const { activeGuest, design, editCanvas, readyCanvas } = require('./plugins.cjs');

const boundPanel = '[data-lobster-plugin-panel]:not([data-lobster-plugin-panel=""])';

function seedLegacySessionViews(profile) {
  const db = require('better-sqlite3')(profile.dbPath);
  try {
    db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?,?)').run('dsh.plugins.sessionExtensionSettings', JSON.stringify({
      enabled: true, builtinViews: { trajectory: true, stats: true, context: true },
      pinnedViewIds: ['stats', 'context'], alwaysShowWorkbench: false,
    }), Date.now());
  } finally {
    db.close();
  }
}

// A previous client can close after Context registered and before Game Studio did.
function keepOnlyCachedContext(profile) {
  const { DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY: key, SESSION_CONTEXT_TAB } =
    require('../../dist-electron/shared/dshEngine/sessionExtensions.js');
  const db = require('better-sqlite3')(profile.dbPath);
  try {
    const cache = JSON.parse(db.prepare('SELECT value FROM kv WHERE key=?').get(key).value);
    for (const bucket of Object.values(cache.byLocale)) {
      bucket.tabs = bucket.tabs.filter(tab => tab.id === SESSION_CONTEXT_TAB);
    }
    db.prepare('UPDATE kv SET value=? WHERE key=?').run(JSON.stringify(cache), key);
  } finally {
    db.close();
  }
}

async function selectSessionView(page, name) {
  const bar = page.locator('[data-session-extension-bar]');
  await bar.waitFor();
  const direct = bar.getByRole('tab', { name, exact: true });
  if (await direct.isVisible()) return direct.click();
  await bar.locator('[aria-haspopup="menu"]').first().click();
  await page.getByRole('menuitemradio').filter({ has: page.locator('span', { hasText: new RegExp('^' + name + '$') }) }).click();
}

// Electron guests are separate WebContents. Observe the actual request body,
// excluding plugin discovery in the same partition and leaving its routes alone.
async function watchViewRequests(app, sessionId) {
  const { DSH_ECOSYSTEM_PARTITION } = require('../../dist-electron/shared/dshEngine/hostConstants.js');
  return app.evaluateHandle(({ session }, { partition, sessionId }) => {
    const web = session.fromPartition(partition).webRequest;
    const calls = new Map();
    web.onBeforeSendHeaders({ urls: ['http://127.0.0.1/api/session/list', 'http://127.0.0.1/api/session/create'] },
      (request, done) => {
        const id = request.webContentsId;
        const counts = calls.get(id) ?? { lists: 0, unscoped: 0, creates: 0, withSubagents: 0 };
        calls.set(id, counts);
        if (request.url.endsWith('/create')) counts.creates++;
        else {
          counts.lists++;
          try {
            const body = Buffer.concat(request.uploadData.map(part => part.bytes));
            const args = JSON.parse(body.toString()).payload.args;
            if (args._request?.lobsterSessionId !== sessionId) counts.unscoped++;
            if (args._request?.lobsterIncludeSubagents === true) counts.withSubagents++;
          } catch {
            counts.unscoped++;
          }
        }
        done({});
      });
    return ids => {
      web.onBeforeSendHeaders(null);
      return ids.map(id => calls.get(id));
    };
  }, { partition: DSH_ECOSYSTEM_PARTITION, sessionId });
}

// Observe the entire guest lifecycle, including the time before plugin registration.
async function watchPluginMounts(desktop) {
  await desktop.app.context().addInitScript(() => {
    if (window.top !== window) return;
    const selector = '[data-conversation-scroll], [data-composer-seat], [data-chat-flow]';
    window.mountedDshConversation = false;
    // dsh-context cancels the unused response body as soon as fetch resolves.
    // Observe its actual HTTP status before Playwright sees ERR_ABORTED.
    const fetch = window.fetch.bind(window);
    window.watchStatuses = [];
    window.fetch = (...args) => {
      const pending = fetch(...args);
      if (typeof args[0] === 'string' && args[0].endsWith('api/dsh-context/watch')) {
        const i = window.watchStatuses.push(null) - 1;
        pending.then(r => { window.watchStatuses[i] = r.status; }, () => { window.watchStatuses[i] = -1; });
      }
      return pending;
    };
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && (node.matches(selector) || node.querySelector(selector))) {
            window.mountedDshConversation = true;
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

async function checkPluginOnly(client) {
  await client.locator('[data-lobster-plugin-panel]').waitFor({ state: 'attached' });
  assert.equal(await client.locator('[data-conversation-scroll], [data-composer-seat], [data-chat-flow]').count(), 0);
  assert.equal(await client.evaluate(() => window.mountedDshConversation), false);
  assert.equal(await client.evaluate(() => typeof window.electron), 'undefined');
}

async function verifyNativeChat({ desktop, model, profile, step, capture, relaunch }) {
  const { page, native, input, send, rows } = desktop;
  const hasContext = !!profile.versions['dsh-context'];
  const registered = (owner = page) => owner.evaluate(async () =>
    (await window.electron.dshHost.listSessionExtensions()).catalog.items.filter(item => item.kind === 'conversation-view'));
  const checkDefaultChat = async () => {
    assert.equal(await page.locator('[data-session-observability-view], [data-workbench-transcript][inert]').count(), 0);
    if (!hasContext) assert(!native());
    // A first install may use an unmounted catalog client. It must not open a conversation.
    for (const client of desktop.pages().filter(p => p !== page)) {
      assert.equal(await client.locator(boundPanel + ', [data-conversation-scroll], [data-composer-seat]').count(), 0);
    }
  };
  const active = () => rows('select id, status from cowork_sessions order by created_at desc limit 1')[0];
  const complete = async (start, count) => {
    await until(() => model.calls.length >= start + count && active()?.status === 'completed', 'DSH response');
    assert.equal(model.calls.length, start + count);
  };
  const tool = async (prompt, name, args, count = 2) => {
    const start = model.calls.length;
    model.reply(prompt, { tool: name, args });
    await send(prompt);
    await complete(start, count);
    assert(model.calls[start].tools.some(t => t.name === name), name + ' not registered');
    const last = rows('select content, metadata from cowork_messages where session_id=? and type=? order by rowid desc limit 1',
      active().id, 'tool_result')[0];
    assert(last && !JSON.parse(last.metadata).isError, last?.content.slice(0, 140));
  };
  const card = kind => page.locator('[data-plugin-result="' + kind + '"]').last();
  const open = async kind => {
    await card(kind).click();
    const client = await until(() => native(), 'opt-in plugin workspace');
    client.setDefaultTimeout(12_000);
    await checkPluginOnly(client);
    return client;
  };
  const close = async () => {
    await checkPluginOnly(native());
    await page.getByRole('button', { name: '返回对话', exact: true }).click();
    await page.getByRole('dialog', { name: '插件工作台' }).waitFor({ state: 'hidden' });
    await until(() => !native(), 'released plugin client', 5000);
    assert.equal(await page.locator('[data-workbench-transcript]').evaluate(node => node.inert), false);
  };
  const title = '桌面会话验证';
  await step('原生首页、发送、历史与未知命令', async () => {
    assert.equal(await page.evaluate(() => window.electron.dshHost.nativeChat), true);
    assert(!native());
    await send(title);
    await complete(0, 1);
    await page.getByText('工作台测试完成', { exact: true }).first().waitFor();
    await send('/missing-plugin-command test');
    await page.getByText('未找到匹配的指令，请检查名称。').first().waitFor();
    assert.equal(await input().inputValue(), '/missing-plugin-command test');
    assert.equal(model.calls.length, 1);
    assert.equal(rows('select count(*) as n from cowork_sessions')[0].n, 1);
    await input().fill('');
    if (hasContext) {
      await until(async () => (await registered()).some(item => item.id === 'fleet' && item.pluginName === 'dsh-context'),
        'cold dsh-context registration before opening any plugin or trajectory');
    }
    assert.deepEqual((await registered()).map(item => item.id), hasContext ? ['trajectory', 'context', 'fleet'] : ['trajectory']);
    await checkDefaultChat();
    const header = page.locator('[data-session-header-left]');
    await header.getByRole('button', { name: '会话上下文', exact: true }).waitFor();
    assert.equal(await header.getByRole('button', { name: '插件工作台', exact: true }).count(), 0);
    await capture(page, 'native-chat');
    const started = Date.now();
    await page.getByRole('button', { name: '设置', exact: true }).first().click();
    const settings = page.locator('[data-skin-settings]');
    await settings.waitFor();
    const settingsMs = Date.now() - started;
    await settings.getByRole('button', { name: '插件', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await checkDefaultChat();
    assert.equal(model.calls.length, 1);
    return { calls: 1, workbench: false, settingsMs };
  });
  await step('原生媒体历史在 Host 重启后保留播放器', async () => {
    fs.copyFileSync(path.resolve(__dirname, '../../specs/features/artifacts/generated-video-share-web-demo/demo-video.mp4'),
      path.join(profile.cwd, 'film.mp4'));
    fs.writeFileSync(path.join(profile.cwd, 'index.html'), '<!doctype html><title>交付预览</title>');
    const prompt = '查看交付文件';
    const before = model.calls.length;
    model.reply(prompt, { text: '[film.mp4](./film.mp4)\n\n[index.html](./index.html)' });
    await send(prompt);
    await complete(before, 1);
    const player = page.locator('[data-inline-video-id]').first();
    await player.waitFor();
    await page.getByRole('complementary').getByRole('button', { name: '新建任务', exact: true }).first().click();
    await page.locator('[data-home-artifact-panel-toggle]').waitFor();
    await page.getByRole('treeitem', { name: new RegExp(title) }).first().click();
    await player.getByRole('button', { name: /播放.*film/ }).click();
    const video = await player.locator('video').elementHandle();
    await page.waitForFunction(v => v.currentTime > 0.2, video);
    assert((await page.evaluate(() => window.electron.dshHost.restart()))?.ok);
    await until(() => page.evaluate(async () => (await window.electron.dshHost.getStatus()).phase === 'ready'), 'Host ready');
    await page.waitForFunction(v => v.currentTime > 1, video);
    assert(await video.evaluate(v =>
      v.isConnected && v === document.querySelector('[data-inline-video-id] video') && !v.error));
    await capture(page, 'native-media');
    await video.evaluate(v => v.pause());
    await video.dispose();
    assert(!native());
    assert.equal(model.calls.length, before + 1);
    assert.equal(rows('select count(*) as n from cowork_sessions')[0].n, 1);
  });
  await step('DSH 原版轨迹和已注册的插件视图，切回对话保留播放器与草稿', async () => {
    const calls = model.calls.length;
    const draft = '视图切换保留草稿';
    await input().fill(draft);
    const player = await page.locator('[data-inline-video-id]').first().elementHandle();
    const session = rows('select claude_session_id from cowork_sessions')[0].claude_session_id.replace(/^dsh:/, '');
    const views = [['trajectory', '轨迹']];
    if (hasContext) views.push(['context', '上下文'], ['fleet', '编队']);
    const counts = {};
    const requests = await watchViewRequests(desktop.app, session);
    let trajectoryId;
    let contextId;
    let contextStart;
    for (const [view, name] of views) {
      await until(async () => (await registered()).some(item => item.id === view), 'registered ' + view);
      let warmId;
      if (view === 'trajectory' && hasContext) {
        const tab = page.locator('[data-session-extension-bar]').getByRole('tab', { name, exact: true });
        await tab.hover();
        const warm = page.locator('[data-session-observability-view="trajectory"][aria-hidden="true"] webview');
        await warm.waitFor({ state: 'attached' });
        warmId = await until(() => warm.evaluate(async node => {
          try {
            const ready = await node.executeJavaScript(`location.hash.includes('prewarm=1')
              && !!window.__DSH_BOOT__ && !document.documentElement.dataset.lobsterEmbedTarget
              && !document.querySelector('[data-conversation-variant="main"][data-conversation-session]')`);
            return ready && node.getWebContentsId();
          } catch { return false; }
        }), 'prewarm without opening a conversation');
        assert.equal(await input().inputValue(), draft);
      }
      await selectSessionView(page, name);
      const guest = page.locator('[data-session-observability-view="' + view + '"] webview:visible');
      await guest.waitFor({ timeout: 20_000 });
      const id = await guest.evaluate(node => node.getWebContentsId());
      if (warmId) assert.equal(id, warmId, 'Click must reuse the prepared page');
      const content = await until(async () => {
        const box = await guest.boundingBox();
        const state = await desktop.app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript(`({
          target: document.documentElement.dataset.lobsterEmbedTarget,
          width: innerWidth, height: innerHeight,
          rows: document.querySelectorAll('[data-trajectory-row-key]').length,
          context: document.body.innerText.includes('上下文统计'),
          fleet: document.body.innerText.includes('Agent 网络') || document.body.innerText.includes('多 Agent 编队'),
          stats: [...document.querySelectorAll('[data-conversation-tabs] [role="tab"]')].some(el => el.textContent.trim() === '统计'),
          isolated: typeof window.electron === 'undefined'
        })`), id);
        return box && Math.abs(box.width - state.width) <= 1 && Math.abs(box.height - state.height) <= 1
          && state.target === 'session-view:' + session + ':' + view
          && (view === 'trajectory' ? state.rows >= 2 : state[view]) && state;
      }, 'rendered DSH ' + view, 15_000);
      assert(content.isolated && !content.stats);
      counts[view] = view === 'trajectory' ? content.rows : content[view];
      await guest.evaluate(node => node.executeJavaScript(
        'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))'));
      await capture(page, 'dsh-' + view + '-session', id);
      if (view === 'trajectory') {
        trajectoryId = id;
        const state = await guest.evaluate(node => node.executeJavaScript(`({
          session: window.lobsterTrajectorySessionId,
          started: performance.timeOrigin,
          modules: window.__DSH_BOOT__?.entries.map(row => row.id),
          plugins: performance.getEntriesByType('resource').filter(entry => entry.initiatorType === 'script')
            .map(entry => new URL(entry.name)).filter(url => url.pathname.startsWith('/plugins/'))
            .map(url => url.pathname + url.search)
        })`));
        assert.equal(state.session, session);
        const official = '@deepseek-ai/dsh-client-ui-trajectory';
        const excluded = ['@deepseek-ai/dsh-client-hmr', ...Object.keys(profile.versions)];
        if (state.modules) {
          assert(state.modules.includes(official));
          assert.deepEqual(state.modules.filter(id => excluded.includes(id)), []);
        }
        assert(!state.plugins.some(url => excluded.some(id => url.includes(id + '/'))),
          'Trajectory executed a plugin outside its own client');
        await selectSessionView(page, '对话');
        await page.locator('[data-session-observability-view="trajectory"][aria-hidden="true"] webview')
          .waitFor({ state: 'attached' });
        assert.equal(await input().inputValue(), draft);
        await selectSessionView(page, name);
        await guest.waitFor();
        assert.equal(await guest.evaluate(node => node.getWebContentsId()), trajectoryId);
        const reopened = await guest.evaluate(node => node.executeJavaScript(`({
          started: performance.timeOrigin, target: document.documentElement.dataset.lobsterEmbedTarget,
          rows: document.querySelectorAll('[data-trajectory-row-key]').length
        })`));
        assert.equal(reopened.started, state.started, 'Retained guest reloaded its document');
        assert.equal(reopened.target, content.target);
        assert(reopened.rows >= 2);
        counts.trajectoryReused = true;
      } else {
        assert.notEqual(id, trajectoryId);
        const scoped = await guest.evaluate(node => node.executeJavaScript(`({
          trajectory: !!window.lobsterTrajectorySessionId, session: window.lobsterContextSessionId,
          started: performance.timeOrigin, modules: window.__DSH_BOOT__?.entries.map(row => row.id),
        })`));
        assert(!scoped.trajectory && scoped.session === session);
        assert(scoped.modules.includes('dsh-context'));
        assert(!scoped.modules.some(key => key !== 'dsh-context' && Object.hasOwn(profile.versions, key)));
        contextId ??= id;
        contextStart ??= scoped.started;
        assert.equal(id, contextId);
        assert.equal(scoped.started, contextStart);
      }
    }
    assert.deepEqual((await registered()).map(item => [item.id, item.builtin]),
      views.map(([id]) => [id, id === 'trajectory']));
    await selectSessionView(page, '对话');
    await page.locator('[data-session-observability-view][aria-hidden="false"]').waitFor({ state: 'detached' });
    if (hasContext) {
      const contextActive = () => desktop.app.evaluate(({ webContents }, id) =>
        webContents.fromId(id).executeJavaScript(`!document.documentElement.hasAttribute('data-lobster-embed-paused')
          && document.body.innerText.includes('上下文统计')`), contextId);
      await until(() => desktop.app.evaluate(({ webContents }, id) =>
        webContents.fromId(id).executeJavaScript(`document.documentElement.hasAttribute('data-lobster-embed-paused')
          && !/Agent 网络|多 Agent 编队/.test(document.body.innerText)`), contextId), 'paused fleet effects');
      for (const [view, name, expected] of [['context', '上下文', contextId], ['trajectory', '轨迹', trajectoryId]]) {
        await selectSessionView(page, name);
        const guest = page.locator('[data-session-observability-view="' + view + '"] webview:visible');
        await guest.waitFor();
        assert.equal(await guest.evaluate(node => node.getWebContentsId()), expected);
        assert.equal(await guest.evaluate(node => node.executeJavaScript('document.documentElement.dataset.lobsterEmbedTarget')),
          'session-view:' + session + ':' + view);
        if (view === 'context') await until(contextActive, 'visible context after resume');
      }
      counts.contextReused = true;
      await selectSessionView(page, '对话');
    }
    const guests = hasContext ? [trajectoryId, contextId] : [trajectoryId];
    const observed = await requests.evaluate((stop, ids) => stop(ids), guests);
    await requests.dispose();
    for (const [index, result] of observed.entries()) {
      assert(result?.lists > 0, 'Expected a session list request from the embedded view');
      assert.equal(result.unscoped, 0, 'A view requested a full or unrelated session list');
      assert.equal(result.creates, 0, 'A view created a new DSH session');
      assert.equal(result.withSubagents, index ? result.lists : 0);
      counts[index ? 'contextRequests' : 'trajectoryRequests'] = result;
    }
    assert(await player.evaluate(node => node.isConnected));
    await player.dispose();
    assert.equal(await input().inputValue(), draft);
    await input().fill('');
    if (!hasContext) {
      await page.getByRole('complementary').getByRole('button', { name: '新建任务', exact: true }).first().click();
      await page.locator('[data-session-observability-view]').waitFor({ state: 'detached' });
    }
    assert.equal(calls, model.calls.length);
    return counts;
  });
  if (!hasContext) return;
  await watchPluginMounts(desktop);
  const enable = group => tool('加载 ' + group, 'lobster_enable_plugin_tools', { group });
  await step('Game Studio 生成、原生摘要与会话命令', async () => {
    await enable('game-studio');
    await tool('创建游戏项目', 'game_studio_create', {
      path: 'atelier', title: '星空小站', orientation: 'portrait', template: 'collector',
    });
    assert(fs.existsSync(path.join(profile.cwd, 'atelier', 'game.json')));
    await card('game').waitFor();
    const before = model.calls.length;
    if (profile.versions['dsh-zh-slash']) {
      await input().focus();
      await page.keyboard.insertText('、');
      await until(async () => (await input().inputValue()) === '/', 'native Chinese slash', 3500);
    }
    await input().fill('/game-st');
    await page.getByRole('option', { name: /^\/game-studio\b/ }).first().click();
    await send('/game-studio status {"project":"atelier"}');
    await until(async () => (await input().inputValue()) === '', 'command completion', 10_000);
    assert.equal(before, model.calls.length);
    assert(!native());
    assert.equal(await page.locator('[data-session-observability-view][aria-hidden="false"]').count(), 0);
    await capture(page, 'native-command');
    const draft = '调整游戏说明';
    await input().fill(draft);
    const client = await open('game');
    const game = client.getByRole('button', { name: '打开《星空小站》' }).first();
    await game.waitFor();
    await until(() => game.evaluate(el => {
      const area = el.closest('[data-dockkit-host="dock"]')?.getBoundingClientRect();
      return area && area.width > window.innerWidth * 0.95;
    }), 'only the game shelf occupies the plugin surface', 3000);
    await capture(client, 'plugin-games');
    await game.click();
    const frame = await until(async () => {
      for (const child of client.frames()) {
        if (child.parentFrame() && await child.locator('canvas').first().isVisible()) return child;
      }
    }, 'play the game from a native result');
    await frame.locator('canvas').first().click();
    await frame.locator('canvas').first().press('ArrowRight');
    await capture(client, 'plugin-play');
    await close();
    assert.equal(await input().inputValue(), draft);
    assert.equal(before, model.calls.length);
    await input().fill('');
  });
  if (profile.versions['deep-view']) {
    await step('Deep View 待答卡、插件沙箱和一次性提交', async () => {
      await tool('确认交付', 'show_view', {
        title: '交付检查', view: { type: 'confirm', id: 'review', confirmLabel: '本地确认', cancelLabel: '修改方案' },
      }, 1);
      await card('view').waitFor();
      const before = model.calls.length;
      assert(!native());
      await input().fill('未发出的草稿');
      await capture(page, 'native-result');
      const client = await open('view');
      const confirm = client.getByRole('button', { name: '本地确认', exact: true }).first();
      await confirm.waitFor();
      await confirm.click({ trial: true });
      await client.evaluate(() => Promise.all(document.getAnimations()
        .filter(animation => animation.effect?.getTiming().iterations === 1 && animation.effect.getComputedTiming().endTime < 1000)
        .map(animation => animation.finished.catch(() => {}))));
      await capture(client, 'plugin-view');
      assert.equal(before, model.calls.length);
      await confirm.click();
      await complete(before, 1);
      assert(JSON.stringify(model.calls.at(-1).messages.at(-1)).includes('answer_to_pending_view'));
      const answers = rows('select content from cowork_messages where session_id=? and type=?', active().id, 'user');
      assert.equal(answers.filter(row => row.content.includes('answer_to_pending_view')).length, 1);
      await close();
      assert.equal(await input().inputValue(), '未发出的草稿');
      await input().fill('');
      await page.getByText('交付检查 · 本地确认', { exact: true }).first().waitFor();
      await capture(page, 'native-answered');
    });
  }
  await step('OpenPencil 画布与会话恢复', async () => {
    await enable('openpencil');
    const name = 'review.op';
    model.reply(name, { tool: 'openpencil_render', args: { path: name, editable: true, autoOpen: true } });
    await tool('生成设计', 'openpencil_new', { path: name, script: design }, 3);
    assert(fs.existsSync(path.join(profile.cwd, name)));
    await card('design').waitFor();
    const before = model.calls.length;
    const editor = async () => {
      const client = await open('design');
      const dialog = client.getByRole('dialog', { name: /OpenPencil/ });
      const edit = client.getByRole('button', { name: '编辑画布', exact: true }).last();
      await edit.or(dialog).first().waitFor();
      if (!await dialog.isVisible()) await edit.click();
      await readyCanvas(dialog);
      return client;
    };
    const client = await editor();
    await capture(client, 'plugin-design');
    await editCanvas(client, path.join(profile.cwd, name), async () => {
      await page.getByRole('button', { name: '返回对话', exact: true }).click();
      await page.getByText(/插件尚未关闭/).waitFor({ timeout: 7500 });
      assert.equal(native(), client);
    });
    await close();
    const reopened = await editor();
    await capture(reopened, 'plugin-after-save');
    await close();
    assert.equal(model.calls.length, before);
    assert.equal(rows('select count(*) as n from cowork_sessions')[0].n, 1);
    await capture(page, 'native-design');
  });
  let next;
  await step('重启后恢复侧栏入口，点击后再加载全局插件', async () => {
    const before = model.calls.length;
    next = await relaunch(keepOnlyCachedContext, { reuseWorkingDirectory: true });
    const sidebar = next.page.getByRole('complementary');
    const context = sidebar.getByRole('button', { name: /上下文/ }).first();
    await context.waitFor({ timeout: 18_000 });
    assert(!next.native());
    await capture(next.page, 'plugin-shortcuts');
    await context.click();
    const { id } = await activeGuest(next.page, 'on-demand context guest');
    await until(() => next.app.evaluate(({ webContents }, id) =>
      webContents.fromId(id)?.executeJavaScript("document.body.innerText.includes('上下文洞察')"), id), 'live plugin owner');
    await capture(next.page, 'native-context', id);
    await next.page.getByRole('button', { name: '更多操作', exact: true }).last().click();
    await next.page.getByRole('menuitem', { name: '重新加载', exact: true }).waitFor();
    assert.equal(await next.page.getByRole('menuitem', { name: /完整|展开/ }).count(), 0);
    await next.page.keyboard.press('Escape');
    await next.page.getByRole('treeitem', { name: new RegExp(title) }).first().click();
    await next.page.locator('[data-plugin-result="design"]').waitFor();
    assert.equal(model.calls.length, before);
    assert(!next.native());
  });
  await step('首页隐藏会话插件，原会话打开上下文和游戏墙并保留草稿', async () => {
    const { page } = next;
    const before = model.calls.length;
    const sessions = () => next.rows('select id, claude_session_id from cowork_sessions order by id');
    const original = sessions();
    assert.equal(original.length, 1);
    const messages = () => next.rows('select count(*) as n from cowork_messages')[0].n;
    const originalCount = messages();
    await watchPluginMounts(next);
    const guide = page.locator('[data-artifact-new-tab]');
    const plugins = guide.getByRole('group', { name: '插件', exact: true });
    await page.getByRole('complementary').getByRole('button', { name: '新建任务', exact: true }).first().click();
    const home = page.locator('[data-home-artifact-panel-toggle]');
    await home.waitFor();
    if (!await guide.isVisible()) await home.click();
    await checkHomeTools(page);
    await capture(page, 'home-tools');
    assert.deepEqual(sessions(), original);
    await page.getByRole('treeitem', { name: new RegExp(title) }).first().click();
    await page.locator('[data-plugin-result="design"]').waitFor();
    const draft = '本次会话的未发送草稿';
    await next.input().fill(draft);
    await showGuide(page, page);
    const game = plugins.getByRole('button', { name: /^游戏工坊.*游戏墙$/ });
    await game.waitFor({ timeout: 20_000 });
    await capture(page, 'session-tools');
    await plugins.getByRole('button', { name: '上下文', exact: true }).click({ timeout: 20_000 });
    // Discovery can still have an unmounted client. Inspect the actual panel.
    const pluginPanel = () => until(async () => {
      for (const candidate of next.pages()) {
        if (candidate !== page && await candidate.locator(boundPanel).count().catch(() => 0)) return candidate;
      }
    }, 'session plugin');
    const context = await pluginPanel();
    const right = context.locator('[data-sidebar-right-open]');
    await right.getByText('Token 统计', { exact: true }).first().waitFor({ timeout: 15_000 });
    await right.getByText('系统提示词', { exact: true }).first().waitFor({ timeout: 15_000 });
    await checkPluginOnly(context);
    assert.equal(await context.locator('[data-lobster-plugin-panel]').getAttribute('data-lobster-plugin-panel'),
      original[0].claude_session_id.replace(/^dsh:/, ''));
    await capture(context, 'session-tools-context');
    // Some plugin versions predate the watch API.
    await context.waitForFunction(() => !window.watchStatuses.includes(null));
    const watches = await context.evaluate(() => window.watchStatuses);
    for (const status of watches) assert.equal(status, 200, 'context detail subscription returned ' + status);
    await page.getByRole('button', { name: '返回对话', exact: true }).click();
    await until(() => context.isClosed(), 'released context plugin');
    await game.click();
    const client = await pluginPanel();
    await client.getByRole('button', { name: '打开《星空小站》' }).first().waitFor({ timeout: 15_000 });
    await checkPluginOnly(client);
    assert.equal(await client.locator('[data-lobster-plugin-panel]').getAttribute('data-lobster-plugin-panel'),
      original[0].claude_session_id.replace(/^dsh:/, ''));
    await capture(client, 'session-tools-games');
    await page.getByRole('button', { name: '返回对话', exact: true }).click();
    await until(() => client.isClosed(), 'released session plugin');
    assert.equal(await next.input().inputValue(), draft);
    assert.deepEqual(sessions(), original);
    assert.equal(messages(), originalCount);
    assert.equal(model.calls.length, before);
    return { watches };
  });
  await step('停用 dsh-context 后自动回到对话，再启用不夺取焦点', async () => {
    const { page } = next;
    const before = model.calls.length;
    const draft = await next.input().inputValue();
    const toggle = async enabled => {
      const result = await page.evaluate(value => window.electron.dshHost.setPluginEnabled('dsh-context', value), enabled);
      assert(result.ok);
    };
    await selectSessionView(page, '上下文');
    await page.locator('[data-session-observability-view="context"] webview:visible').waitFor({ timeout: 20_000 });
    await toggle(false);
    await until(async () => (await registered(page)).length === 1, 'dsh-context disabled');
    assert.deepEqual((await registered(page)).map(item => item.id), ['trajectory']);
    await page.locator('[data-session-observability-view]').waitFor({ state: 'detached' });
    await page.locator('[data-artifact-new-tab]').getByRole('button', { name: '上下文', exact: true }).waitFor({ state: 'hidden' });
    await capture(page, 'context-disabled');
    await toggle(true);
    await until(async () => (await registered(page)).length === 3, 'dsh-context re-enabled');
    assert.deepEqual((await registered(page)).map(item => item.id), ['trajectory', 'context', 'fleet']);
    await page.locator('[data-artifact-new-tab]').getByRole('button', { name: '上下文', exact: true }).waitFor();
    assert.equal(await page.locator('[data-session-observability-view]').count(), 0);
    assert.equal(await next.input().inputValue(), draft);
    assert.equal(model.calls.length, before);
  });
}
module.exports = { verifyNativeChat, seedLegacySessionViews, selectSessionView };
