const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { PNG } = require('playwright-core/lib/utilsBundle');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');
const { expertName } = require('./catalogs.cjs');

const artifactUI = require('./artifact-ui.cjs');

// The native dock owns its header. Compare the shared launcher artwork
// itself, using the same decoded RGBA pixels on both sides.
async function artifactPixels(guide, captureGuide) {
  // One compositor frame for all four cards. Element screenshots scroll
  // each target separately and can move the last card under the pointer.
  const launchers = ['新建文档', '新建演示文稿', '文件', '浏览器'].map(name => button(guide, name).first());
  const bounds = () => Promise.all(launchers.map(card => card.boundingBox()));
  await Promise.all(launchers.map(card => card.waitFor({ state: 'visible' })));
  const rectangles = await bounds();
  // Rasterize each card in its own layer so the dock's different screen
  // origin cannot change antialiasing at tile boundaries. Keep the exact
  // RGBA comparison and verify that none of the cards moved.
  const previous = [];
  let shot;
  try {
    for (const card of launchers) {
      previous.push(await card.evaluate(node => {
        const value = node.style.willChange;
        node.style.willChange = 'transform';
        return value;
      }));
    }
    await guide.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await bounds(), rectangles);
    shot = await captureGuide();
  } finally {
    await Promise.all(previous.map((value, i) => launchers[i].evaluate((node, original) => {
      node.style.willChange = original;
    }, value)));
  }
  // Only the desktop PNG carries a display ICC profile on some Macs.
  // Compare every stored RGBA channel before canvas color conversion.
  const image = PNG.sync.read(shot);
  const cards = rectangles.map(box => {
    const [x, y, width, height] = [box.x, box.y, box.width, box.height].map(Math.round);
    assert(width > 0 && height > 0 && x >= 0 && y >= 0
      && x + width <= image.width && y + height <= image.height, 'Artifact launcher outside screenshot');
    const data = Buffer.alloc(width * height * 4);
    PNG.bitblt(image, { width, height, data }, x, y, width, height, 0, 0);
    return { width, height, digest: createHash('sha256').update(data).digest('hex') };
  });
  return { cards, pixels: cards.reduce((n, c) => n + c.width * c.height, 0) };
}

async function waitForArtifact(page, client, card) {
  if (card) {
    await card.waitFor({ timeout: 12000 });
    return page;
  }
  const guide = await artifactUI.guide(page, client);
  await until(() => guide.locator('[data-artifact-new-tab]').evaluate(element => {
    for (let node = element; node; node = node.parentElement) {
      if (getComputedStyle(node).opacity === '0' || node.getAnimations().some(a => a.playState === 'running')) return false;
    }
    return true;
  }), 'Artifact transition', 4000);
  return guide;
}

async function waitForPluginPanel(page, client) {
  await button(page, '新建文档').waitFor({ state: 'hidden' });
  await artifactUI.toggle(client).waitFor();
  const width = await page.locator('[data-workbench-composer]').evaluate(node => node.getBoundingClientRect().width);
  await until(() => client.evaluate(expected => {
    const panel = document.querySelector('[data-sidebar-right-open]');
    if (!panel || Math.abs(innerWidth - expected) >= 2) return false;
    // DSH retains an inactive host with zero width for each previous tab.
    const host = panel.querySelector('[data-dockkit-host="dock"]:not([hidden])');
    if (!host || getComputedStyle(host).visibility !== 'visible') return false;
    const rect = host.getBoundingClientRect();
    return rect.width > 0 && rect.right <= innerWidth + 1 && !host.getAnimations().some(a => a.playState === 'running');
  }, width), 'plugin panel bounds', 4500);
}

async function verifyPanels({ desktop, model, step, capture, profile }, enabled) {
  const mode = enabled ? '工作台' : '现版';
  const { page, send, input, rows, native } = desktop;
  const title = 'WB-33 业务面板';
  const draft = '保留在输入框里的引用说明';
  const start = model.calls.length;
  const click = name => page.getByRole('button', { name }).first().click();
  const show = async (content, screenshot) => {
    const expected = content instanceof RegExp ? page.getByText(content).first() : content;
    await expected.waitFor();
    await expected.evaluate(async element => {
      await document.fonts.ready;
      const animations = [];
      for (let parent = element; parent; parent = parent.parentElement) {
        animations.push(...parent.getAnimations().filter(item => item.effect.getTiming().iterations !== Infinity));
      }
      await Promise.allSettled(animations.map(animation => animation.finished));
    });
    if (screenshot === 'kits' || screenshot === 'skills') {
      await page.locator('.grid[aria-hidden="true"] > .animate-pulse').first().waitFor({ state: 'hidden' });
    }
    await expected.scrollIntoViewIfNeeded();
    const bounds = await expected.boundingBox();
    assert(bounds && bounds.x >= 0 && bounds.width > 0 && bounds.y < 800, screenshot);
    await capture(page, screenshot);
    return [bounds.x, bounds.y, bounds.width, bounds.height].map(Math.round);
  };
  await step('A1 · ' + mode + '创作入口、样例和返回', async () => {
    const layout = {};
    for (const [label, expected, name] of [
      [/制作幻灯片/, /季度经营汇报/, 'slides'],
      [/深度调研/, /收起/, 'research'],
      [/创建网站/, /收起/, 'website'],
      [/图像创作/, /设计一个原创角色/, 'image'],
      [/探索更多/, /文档写作/, 'explore'],
    ]) {
      await click(label);
      await page.getByText('收起', { exact: true }).last().waitFor();
      layout[name] = await show(expected, 'creation-' + name);
      await page.getByText('收起', { exact: true }).last().click();
    }
    assert.equal(model.calls.length, start);
    assert.equal(rows('select count(*) n from cowork_sessions')[0].n, 0);
    return layout;
  });
  await step('A1 / A7 · ' + mode + '专家、资料库、套件、技能、飞书知识库入口和定时任务', async () => {
    await send(title);
    await until(() => currentTask(desktop, title)?.status === 'completed', title);
    const original = currentTask(desktop, title);
    if (enabled) await waitMounted(desktop, title);
    await input().fill(draft);
    const layout = {};
    await click(/专家广场/);
    layout.experts = await show(page.getByText(expertName, { exact: true }).first(), 'experts');
    await click(/我的文件/);
    layout.library = await show(/本地产物/, 'library');
    await click(/套件·技能·连接器/);
    layout.kits = await show(/按工作场景组合技能/, 'kits');
    await page.getByRole('tab', { name: '技能', exact: true }).click();
    layout.skills = await show(page.getByRole('textbox', { name: /搜索技能/ }), 'skills');
    await page.getByRole('tab', { name: '连接器', exact: true }).click();
    const search = page.getByRole('textbox', { name: /搜索连接器/ });
    await search.fill('飞书');
    layout.knowledge = await show(/云文档和知识库/, 'knowledge-connector');
    await click(/定时任务/);
    layout.scheduled = await show(/按计划自动执行任务/, 'scheduled');
    await session(page, title).first().click();
    if (enabled) await waitMounted(desktop, title);
    await until(async () => await input().inputValue() === draft, 'preserve draft');
    assert.deepEqual(currentTask(desktop, title), original);
    assert.equal(model.calls.length, start + 1);
    return layout;
  });
  await step('A1 / A5 · ' + mode + '从会话最右上角打开预览面板', async () => {
    const source = enabled ? await waitMounted(desktop, title) : page;
    // The Windows caption bar sits above the original session header.
    // The rightmost control must still be the preview, not a second lookalike.
    const toggle = button(source, '打开预览面板');
    const atCorner = await toggle.evaluate(node => {
      const header = node.closest('[data-skin-session-titlebar], [data-slot="conversation.header"] > header');
      if (!header) return false;
      const { top, height } = header.getBoundingClientRect();
      return node.contains(document.elementFromPoint(innerWidth - 32, top + height / 2));
    });
    assert(atCorner, 'Expected the preview toggle at the right edge of the session header');
    await capture(source, 'artifact-closed');
    await toggle.click();
    // Keep the pointer off the cards for original/workbench image comparison.
    await page.mouse.move(90, 540);
    const guide = await waitForArtifact(page, source);
    await button(guide, '更多工具').click();
    await button(guide, '侧边聊天').first().waitFor();
    await guide.keyboard.press('Escape');
    await guide.mouse.move(2, 2);
    if (enabled) await capture(source, 'artifact-open');
    const artifact = await artifactPixels(guide, () => capture(guide, enabled ? 'artifact-content' : 'artifact-open'));
    if (!enabled || !profile.versions['dsh-context']) {
      assert.equal(await guide.getByRole('group', { name: '插件', exact: true }).count(), 0);
    }
    await artifactUI.collapse(page, source);
    await button(page, '新建文档').waitFor({ state: 'hidden' });
    assert.equal(await input().inputValue(), draft);
    assert.equal(model.calls.length, start + 1);
    return artifact;
  });
  if (enabled && profile.versions['dsh-context']) {
    await step('A2 / A5 · 预览面板打开上下文与游戏墙并切回', async () => {
      const client = native();
      const original = currentTask(desktop, title);
      const right = client.locator('[data-sidebar-right-open]');
      const openArtifact = () => artifactUI.showGuide(page, client);
      const guide = await openArtifact();
      const plugins = guide.getByRole('group', { name: '插件', exact: true });
      await button(plugins, '上下文').click();
      await waitForPluginPanel(page, client);
      await right.getByText('Token 统计', { exact: true }).first().waitFor();
      await right.getByText('耗时统计', { exact: true }).first().waitFor();
      await right.getByText('系统提示词', { exact: true }).first().waitFor();
      await capture(client, 'artifact-context');
      await openArtifact();
      await button(guide, '更多工具').click();
      await button(guide, '新建表格').waitFor();
      assert.equal(await plugins.count(), 1, 'already-visible plugins should not repeat in More tools');
      await capture(client, 'artifact-tools');
      await guide.keyboard.press('Escape');
      await button(guide, '新建表格').waitFor({ state: 'hidden' });
      await plugins.first().getByRole('button', { name: /游戏工坊.*游戏墙/ }).click();
      await waitForPluginPanel(page, client);
      await right.getByText('游戏墙', { exact: true }).first().waitFor();
      await capture(client, 'artifact-wall');
      await openArtifact();
      await artifactUI.collapse(page, client);
      await button(client, '打开预览面板').waitFor();
      assert.equal(await input().inputValue(), draft);
      assert.deepEqual(currentTask(desktop, title), original);
      assert.equal(model.calls.length, start + 1);
    });
  }
  await step('A1 · ' + mode + '从会话进入搜索与偏好设置，打开编辑面板和聚焦输入', async () => {
    const press = async chord => {
      const client = enabled ? await waitMounted(desktop, title) : page;
      if (enabled) await client.getByText('工作台测试完成').first().click();
      else await input().focus();
      await client.keyboard.press('ControlOrMeta+' + chord);
    };
    await press('k');
    await page.getByRole('textbox', { name: '搜索任务' }).fill(title);
    await show(page.locator('[data-skin-task-search]').getByText(title, { exact: true }).first(), 'search');
    await page.keyboard.press('Escape');
    await press(',');
    await show(button(page, '外观'), 'settings');
    await page.keyboard.press('Escape');
    await press('Shift+b');
    const target = enabled ? native() : page;
    await waitForArtifact(page, target);
    await artifactUI.collapse(page, target);
    await press('l');
    await until(() => input().evaluate(node => node === document.activeElement), 'focus shortcut');
    assert.equal(await input().inputValue(), draft);
    assert.equal(model.calls.length, start + 1);
    if (enabled) assert.equal(await native().evaluate(() => typeof window.electron), 'undefined');
  });
}

module.exports = { verifyPanels, waitForArtifact, waitForPluginPanel };
