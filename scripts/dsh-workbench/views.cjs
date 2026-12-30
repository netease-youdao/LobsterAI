const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { until, launch } = require('./desktop.cjs');
const { openFromHistory, readyCanvas, title } = require('./plugins.cjs');
const { button, session, waitMounted } = require('./sessions.cjs');
const artifactUI = require('./artifact-ui.cjs');
const { memory, scrollFrames, summary } = require('./performance.cjs');

async function measureCanvas(desktop, enabled) {
  const { page, native } = desktop;
  const opened = performance.now();
  await session(page, title).click();
  if (!enabled) await button(page, '在原会话查看插件结果').first().click();
  const client = enabled ? await waitMounted(desktop, title) : await until(native, 'legacy workbench');
  const times = [];
  const before = await memory(desktop);
  let initial;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    await openFromHistory(client);
    const editor = client.getByRole('dialog', { name: /OpenPencil/ });
    try {
      await readyCanvas(editor);
    } catch (error) {
      console.log('Editor state', i, (await editor.innerText()).replace(/\S*\/\S*/g, '[path]').slice(-240));
      throw error;
    }
    initial ??= Math.round(performance.now() - opened);
    times.push(Math.round(performance.now() - start));
    if (i < 2) await button(editor, '关闭').click();
  }
  const loaded = await memory(desktop);
  await button(client.getByRole('dialog', { name: /OpenPencil/ }), '关闭').click();
  if (!enabled) await button(page, '返回对话').first().click();
  await delay(900);
  return { initial, canvas: summary(times), memoryMiB: { before, loaded, closed: await memory(desktop) } };
}

async function measureDocuments(desktop, enabled, prefix = 'WB-多文档-') {
  const { page, pages } = desktop;
  const before = await memory(desktop);
  const source = enabled ? await waitMounted(desktop, title) : page;
  await button(source, '打开预览面板').click();
  const tabs = enabled ? artifactUI.title(source, /\.docx$/) : page.getByRole('button', { name: /\.docx$/ });
  for (let i = 0; i < 2; i++) {
    if (i) await button(source, enabled ? '新标签页' : '添加标签页').first().click();
    const guide = await artifactUI.guide(page, source);
    await button(guide, '新建文档').first().click();
    await until(async () => (await tabs.count()) === i + 1, 'Word tab');
    const word = await until(() => pages().find(p => p.url().includes('/word-panel.html')), 'Word');
    await word.locator('.docx-pages:visible').first().waitFor({ timeout: 15_000 });
    await word.locator('.docx-pages:visible').first().click({ position: { x: 84, y: 69 } });
    await word.keyboard.insertText(prefix + i);
    await word.keyboard.press('ControlOrMeta+s');
  }
  const word = pages().find(p => p.url().includes('/word-panel.html'));
  const times = [];
  for (let i = 0; i < 8; i++) {
    const start = performance.now();
    await tabs.nth(i % 2).click();
    await word.getByText(prefix + i % 2).first().waitFor({ timeout: 4000 });
    times.push(Math.round(performance.now() - start));
  }
  const frames = await scrollFrames(source, enabled);
  assert(frames.moved > 500);
  const loaded = await memory(desktop);
  // The blank documents use the same fonts. Count the editor's private
  // browser faces, including those in parked editors, after timing is over.
  const wordFonts = await word.evaluate(() => {
    const faces = Array.from(document.fonts).filter(face =>
      face.status === 'loaded' && face.family.startsWith('docx-embedded-'));
    const slots = new Set(faces.map(face => JSON.stringify([face.family, face.weight, face.style])));
    return { registered: faces.length, unique: slots.size };
  });
  assert(wordFonts.registered > 0, 'Expected loaded Word fonts');
  assert.equal(wordFonts.registered, wordFonts.unique, 'Repeated Word font registrations across documents');
  for (let remaining = 2; remaining; remaining--) {
    if (enabled) await artifactUI.closeTab(tabs.last());
    else await button(page, '关闭标签页').last().click();
    await until(async () => await tabs.count() === remaining - 1, 'closed Word tab');
  }
  await delay(900);
  return {
    switches: summary(times), scroll: summary(frames.intervals), wheel: frames.wheel, wordFonts,
    memoryMiB: { before, loaded, closed: await memory(desktop) },
  };
}

async function verifyViews({ desktop, profile, model, step, capture }) {
  const expected = model.calls.length;
  let current = desktop;
  try {
    for (const enabled of [false, true]) {
      const name = enabled ? '工作台' : '现版';
      await current.shutdown();
      current = await launch(profile, model, { disabled: !enabled });
      await step('A9 · ' + name + '历史画布', async () => ({
        startup: current.timeToInput, ...await measureCanvas(current, enabled),
      }));
      await step('A9 · ' + name + '双文档切换', () => measureDocuments(current, enabled));
      assert.equal(model.calls.length, expected);
      assert.deepEqual(current.errors, []);
    }
  } catch (error) {
    await capture(current.page, 'failed-view');
    if (current.native()) await capture(current.native(), 'failed-client');
    throw error;
  } finally {
    await current.shutdown();
  }
}

module.exports = { verifyViews, measureCanvas, measureDocuments };
