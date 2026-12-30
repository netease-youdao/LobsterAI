const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./desktop.cjs');
const { title } = require('./plugins.cjs');
const { button, session, waitMounted } = require('./sessions.cjs');
const { seed, titles, memory, scrollFrames, summary } = require('./performance.cjs');
const { measureCanvas, measureDocuments } = require('./views.cjs');

// The window and Host stay alive throughout the loop. Do not request GC.
async function sample(desktop) {
  const snapshot = await memory(desktop);
  const contents = await desktop.app.evaluate(({ webContents }) => webContents.getAllWebContents()
    .filter(w => !w.isDestroyed()).map(w => w.getType()).sort());
  const renderers = [];
  const word = desktop.pages().find(p => p.url().includes('/word-panel.html'));
  for (const [name, client] of Object.entries({ shell: desktop.page, preview: desktop.native(), word })) {
    if (!client) continue;
    const cdp = await client.context().newCDPSession(client);
    try {
      const { usedSize } = await cdp.send('Runtime.getHeapUsage');
      const counters = await cdp.send('Memory.getDOMCounters');
      renderers.push({ name, usedMiB: Math.round(usedSize / 1048576), ...counters });
    } finally {
      await cdp.detach();
    }
  }
  return { ...snapshot, contents, renderers };
}

async function verifySoak(ctx) {
  const { desktop, model, step, capture } = ctx;
  const { page, input, native } = desktop;
  const rounds = Number(process.env.WORKBENCH_SOAK_ROUNDS || 2);
  assert(Number.isInteger(rounds) && rounds >= 2 && rounds <= 240);
  await step('A9 · 两段八轮长对话逐条核对', async () => {
    const start = model.calls.length;
    await seed(ctx);
    assert.equal(model.calls.length - start, 16);
    return { calls: 16 };
  });
  const expected = model.calls.length;
  const started = performance.now();
  const drafts = new Map();
  const settled = [];
  for (let n = 1; n <= rounds; n++) {
    await step('A9 · 同窗连续办公 ' + n, async () => {
      const canvas = await measureCanvas(desktop, true);
      const docs = await measureDocuments(desktop, true, 'WB-' + n + '-文档-');
      const collapse = desktop.native().locator('[data-sidebar-right-open]:visible [data-sidebar-right-toggle]').first();
      if (await collapse.isVisible()) await collapse.click();
      await button(await waitMounted(desktop, title), '打开预览面板').waitFor();
      const measuredAt = performance.now();
      const closed = await sample(desktop);
      const switches = [];
      for (let i = 0; i < 8; i++) {
        const target = titles[i % titles.length];
        const start = performance.now();
        await session(page, target).click();
        const client = await waitMounted(desktop, target);
        await client.getByText(target + ' 末轮内容').first().waitFor();
        const editor = input();
        await until(async () => await editor.inputValue() === (drafts.get(target) || ''), 'restore draft ' + target);
        await editor.focus();
        assert(await editor.evaluate(node => document.activeElement === node));
        switches.push(Math.round(performance.now() - start));
        const draft = target + ' 草稿-' + n + '-' + i;
        await editor.fill(draft);
        drafts.set(target, draft);
      }
      const frames = await scrollFrames(native(), true);
      assert(frames.moved > 500);
      const samples = [];
      for (const ms of [5000, 15000]) {
        await delay(Math.max(0, measuredAt + ms - performance.now()));
        samples.push({ ms: Math.round(performance.now() - measuredAt), ...await sample(desktop) });
      }
      assert.equal(model.calls.length, expected);
      assert.deepEqual(desktop.errors, []);
      const idle = samples.at(-1);
      if (settled.length) assert.deepEqual(idle.contents, settled[0].contents, 'WebContents retained across cycles');
      settled.push(idle);
      if (n === rounds) await capture(native(), 'soak-last');
      return { canvas, docs, closed, switches: summary(switches), scroll: summary(frames.intervals), wheel: frames.wheel, samples };
    });
  }
  await step('A9 · 关闭后内存和窗口数量', async () => {
    const counters = require('./compare.cjs').restingCounters(settled);
    if (counters) assert.deepEqual(counters.growth, [], 'Resting DOM counters increased in every window');
    return {
      counters,
      rounds, elapsedMs: Math.round(performance.now() - started),
      contents: settled.map(row => row.contents.length),
      electronMiB: settled.map(row => row.electron),
      hostMiB: settled.map(row => row.host),
      totalMiB: settled.map(row => row.total),
      heapMiB: settled.map(row => row.renderers.map(renderer => renderer.usedMiB)),
    };
  });
}

module.exports = { verifySoak };
