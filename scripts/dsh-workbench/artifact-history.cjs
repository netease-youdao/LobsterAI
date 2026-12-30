'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { createProfile, launch, until } = require('./desktop.cjs');
const { startModel } = require('./model.cjs');
const { button, session, currentTask, waitMounted } = require('./sessions.cjs');
const { summary, seed, titles: longTitles } = require('./performance.cjs');

const marker = '/artifact-surface.html';
const open = '打开预览面板';
const close = '[data-sidebar-right-open] [data-sidebar-right-toggle]';
async function guideVisibility(desktop) {
  return desktop.app.evaluate(({ BrowserWindow }, { main, marker }) => {
    const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === main);
    const views = owner.contentView.children.filter(view => view.getVisible());
    const surfaces = views.filter(view => view.webContents?.getURL().includes(marker));
    if (surfaces.length !== 1) return { count: surfaces.length, onTop: false };
    // getVisible() and Playwright both see through an overlapping native sibling.
    const bounds = surfaces[0].getBounds();
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    const front = views.findLast(view => {
      const { x, y, width, height } = view.getBounds();
      return cx >= x && cx < x + width && cy >= y && cy < y + height;
    });
    return { count: 1, onTop: front === surfaces[0] };
  }, { main: desktop.page.url(), marker });
}

async function run() {
  const model = await startModel();
  const profile = createProfile(model);
  const longHistory = process.env.WORKBENCH_ARTIFACT_LONG === '1';
  const titles = longHistory ? longTitles : ['WB 旧任务甲', 'WB 旧任务乙'];
  let desktop;
  try {
    desktop = await launch(profile, model);
    let { page, pages } = desktop;
    const { send } = desktop;
    const goHome = async () => {
      await button(page.getByRole('tree'), '新建任务').last().click();
      await page.locator('[data-home-artifact-panel-toggle]').waitFor();
    };
    const rendererCount = () => desktop.app.evaluate(({ webContents }, suffix) =>
      webContents.getAllWebContents().filter(w => w.getURL().includes(suffix)).length, marker);
    if (longHistory) {
      await seed({ desktop, model }, { mountFirstTurn: true });
      await until(async () => await rendererCount() === 1, 'a single prewarmed guide');
      await goHome();
      const left = Date.now();
      await until(async () => await rendererCount() === 0, 'unused guide released on home', 75000);
      console.log('Unused guide released after ms', Date.now() - left);
    } else {
      for (const title of titles) {
        await send(title);
        await until(() => currentTask(desktop, title)?.status === 'completed', 'task completed', 80000);
        await waitMounted(desktop, title);
        await until(async () => await rendererCount() === 1, 'guide warmed before leaving the workbench');
        await goHome();
      }
    }
    const select = async i => {
      await session(page, titles[i]).first().click();
      return waitMounted(desktop, titles[i]);
    };
    const started = Date.now();
    let client = await select(0);
    await button(client, open).first().waitFor();
    const result = { cold: [], warm: [], switch: [], restart: [] };
    const retired = new Set();
    const findGuide = async () => {
      const start = performance.now();
      while (performance.now() - start < 32000) {
        if ((await guideVisibility(desktop)).onTop) {
          for (const guest of pages().filter(p => !retired.has(p) && p.url().includes(marker))) {
            if (await guest.locator('[data-artifact-new-tab] input').first().isVisible().catch(() => false)
              && await button(guest, '新建文档').first().isEnabled({ timeout: 500 })) return guest;
          }
        }
        await delay(15);
      }
      throw Error('No unobstructed, interactive guide');
    };
    const stages = [];
    const switchCount = Number(process.env.WORKBENCH_SWITCHES || 8);
    assert(Number.isInteger(switchCount) && switchCount >= 8 && switchCount <= 200);
    // Preserve end-to-end wall time, and independently time from the actual
    // click event (Playwright waits for stability before it emits the click).
    const trace = async client => {
      await client.evaluate(() => {
        window.artifactTimings = {};
        document.addEventListener('click', () => {
          window.artifactTimings = { click: Date.now() };
        }, true);
        document.addEventListener('transitionrun', e => {
          if (e.propertyName === 'grid-template-columns') {
            window.artifactTimings.grid = getComputedStyle(e.target).transitionDuration;
          }
        }, true);
      });
    };
    await trace(client);
    await trace(page);
    const measure = async (group, action) => {
      const start = performance.now();
      await action();
      const mounted = Math.round(performance.now() - start);
      const guide = await findGuide();
      const ms = Math.round(performance.now() - start);
      result[group].push(ms);
      const end = Date.now();
      const event = await (group === 'switch' ? page : client).evaluate(() => window.artifactTimings);
      stages.push({ group, actionMs: mounted, readyMs: ms - mounted,
        clickMs: event?.click ? end - event.click : undefined, grid: event?.grid });
      assert.equal(await rendererCount(), 1, 'single-pane history must not keep a second preview renderer');
      const input = guide.locator('[data-artifact-new-tab] input').first();
      await input.fill('test');
      assert.equal(await input.inputValue(), 'test');
      await input.fill('');
      if (group === 'cold') {
        console.log('History selection through first interactive guide ms', end - started);
        const resources = await guide.evaluate(() => {
          const entries = performance.getEntriesByType('resource');
          return { count: entries.length, js: entries.filter(e => e.initiatorType === 'script').length,
            bytes: entries.reduce((n, e) => n + (e.decodedBodySize || 0), 0),
            loaded: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd),
            pageAgeMs: Math.round(performance.now()) };
        });
        console.log('First actionable guide', ms, resources);
      }
      await delay(240);
    };
    await measure('cold', () => button(client, open).first().click());
    for (let i = 0; i < 6; i++) {
      await client.locator(close).first().click();
      await until(async () => (await guideVisibility(desktop)).count === 0, 'guide hidden');
      await delay(220);
      await measure('warm', () => button(client, open).first().click());
    }
    client = await select(1);
    await button(client, open).first().click();
    await findGuide();
    await delay(300);
    for (let i = 0; i < switchCount; i++) {
      await measure('switch', async () => { client = await select(i % 2); });
    }
    assert.deepEqual(desktop.errors, []);
    const guide = await findGuide();
    retired.add(guide);
    const crashed = new Promise(resolve => guide.once('crash', resolve));
    assert(await desktop.app.evaluate(({ webContents }, suffix) => {
      const all = webContents.getAllWebContents();
      const guest = all.find(w => w.getURL().includes(suffix));
      if (!guest || all.some(w => w !== guest && w.getOSProcessId() === guest.getOSProcessId())) return false;
      guest.forcefullyCrashRenderer();
      return true;
    }, marker));
    await Promise.race([crashed, delay(2000)]);
    const start = performance.now();
    const restored = await findGuide();
    const elapsed = Math.round(performance.now() - start);
    const input = restored.locator('[data-artifact-new-tab] input').first();
    await input.fill('restored');
    assert.equal(await input.inputValue(), 'restored');
    console.log('Guide restored after renderer crash', elapsed);
    assert(elapsed < 12000, 'renderer should recover without waiting for the presentation timeout');
    if (desktop.errors[0] === 'Renderer exited') desktop.errors.shift();
    assert.deepEqual(desktop.errors, []);
    await desktop.shutdown();
    desktop = await launch(profile, model, { reuseWorkingDirectory: true });
    ({ page, pages } = desktop);
    const viewport = await desktop.app.evaluate(({ BrowserWindow }, url) => {
      const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
      owner.setContentSize(1153, 631);
      return owner.getContentSize();
    }, page.url());
    console.log('Restart viewport', viewport);
    client = await select(0);
    await trace(client);
    await measure('restart', async () => {
      const show = button(client, open).first();
      if (await show.isVisible()) await show.click();
    });
    assert.deepEqual(desktop.errors, []);
    assert.equal(model.calls.length, longHistory ? 16 : 2);
    console.log('Guide stages', JSON.stringify(stages));
    console.log('Guide latency ms', JSON.stringify(Object.fromEntries(
      Object.entries(result).map(([k, v]) => [k, summary(v)]))));
  } finally {
    if (desktop) await desktop.shutdown();
    model.close();
    fs.rmSync(profile.dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { run };
