'use strict';
const assert = require('node:assert/strict');
const { until } = require('./desktop.cjs');
const { button } = require('./sessions.cjs');

const guideSelector = '[data-artifact-new-tab]';
const active = '[data-sidebar-right-open]:visible';
const toggle = client => client.locator(active + ' [data-sidebar-right-toggle]').first();
const title = (client, text) => client.locator(active + ' .lob-rs-title-text').filter({ hasText: text });
const closeTab = tab => button(tab.locator('xpath=ancestor::*[.//button][1]'), '关闭').first().evaluate(node => node.click());

async function checkHomeTools(page) {
  const home = page.locator(guideSelector);
  const plugins = home.getByRole('group', { name: '插件', exact: true });
  await button(home, '新建终端').waitFor();
  assert.equal(await plugins.count(), 0, 'Home must not include pinned session plugins');
  await button(home, '更多工具').click();
  await button(home, '新建表格').first().waitFor();
  assert.equal(await plugins.count(), 0, 'More tools must not expose session plugins on Home');
  await page.keyboard.press('Escape');
}

async function surface(page, selector = guideSelector) {
  return until(async () => {
    for (const guest of page.context().pages().filter(p => p.url().includes('/artifact-surface.html'))) {
      if (await guest.locator(selector).first().isVisible().catch(() => false)) return guest;
    }
  }, 'visible desktop surface for ' + selector, 16000);
}

async function guide(page, client) {
  const result = client === page ? page : await surface(page);
  await button(result, '新建文档').first().waitFor();
  if (client !== page) {
    await toggle(client).waitFor();
    await button(client, '打开预览面板').first().waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[data-artifact-tab-body]').count(), 0);
    assert.equal(await client.locator(active).count(), 1);
  }
  return result;
}

async function showGuide(page, client) {
  if (client === page) {
    if (await button(page, '打开预览面板').first().isVisible()) await button(page, '打开预览面板').first().click();
    else if (!await page.locator(guideSelector).isVisible()) await button(page, '添加标签页').first().click();
  } else {
    if (!await toggle(client).isVisible()) {
      await button(client, '打开预览面板').first().click();
      await toggle(client).waitFor();
    }
    const add = button(client, '新标签页').first();
    if (await add.isVisible()) await add.click();
  }
  return guide(page, client);
}

async function collapse(page, client) {
  if (page === client) await button(page, '收起预览面板').first().click();
  else await toggle(client).click();
  await button(client, '打开预览面板').first().waitFor();
}

module.exports = { checkHomeTools, closeTab, collapse, guide, showGuide, surface, title, toggle };
