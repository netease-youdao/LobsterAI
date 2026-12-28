const assert = require('node:assert/strict');
const { until } = require('./desktop.cjs');
const { activeGuest } = require('./plugins.cjs');

async function verifyCatalog({ desktop, model, step, capture }) {
  const { page, app } = desktop;
  const button = (node, name) => node.getByRole('button', { name, exact: true });
  const sidebar = page.getByRole('complementary');
  const learn = button(sidebar, '学习');
  const inspect = () => page.evaluate(async () => {
    const result = await window.electron.dshHost.listPlugins({ extensionsOnly: true });
    return Object.fromEntries(result.plugins.map(p => [p.name, p]));
  });
  const toggle = enabled => page.evaluate(enabled =>
    window.electron.dshHost.setPluginEnabled('dsh-grind', enabled), enabled);
  async function board(name) {
    const { id } = await activeGuest(page, 'Grind board');
    const target = await until(() => app.evaluate(({ webContents }, id) =>
      webContents.fromId(id)?.executeJavaScript('(' + function check() {
        const text = document.body.innerText;
        if (text.includes('预览版说明')) {
          Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === '继续')?.click();
          return;
        }
        if (text.includes('稍后配置')) {
          Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === '稍后配置')?.click();
          return;
        }
        const input = document.querySelector('[placeholder*="想弄懂"]');
        if (!input || input.disabled || !text.includes('今天想学点什么')) return;
        input.scrollIntoView({ block: 'center' });
        const bounds = input.getBoundingClientRect();
        if (document.elementFromPoint(bounds.x + 20, bounds.y + 12) !== input) return;
        input.focus();
        if (input.value !== '学习测试') {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, '学习测试');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }
        if (!Array.from(document.querySelectorAll('button')).some(b => b.innerText.trim() === '开始' && !b.disabled)) return;
        return document.documentElement.dataset.lobsterEmbedTarget;
      }.toString() + ')()'), id), 'Grind topic editor');
    assert.equal(target, 'main:diagnostic-tutor-board|dsh-grind');
    await capture(page, name, id);
    return { target };
  }

  await step('DSH-Grind · 冷启动从原生「学习」入口打开并输入主题', async () => {
    await learn.waitFor({ timeout: 45_000 });
    const plugins = await until(async () => {
      const list = await inspect();
      return list['@zseven-w/dsh-openpencil']?.sessionCapabilities?.hasWorkbenchFeatures
        && list['@zseven-w/dsh-game-studio']?.sessionCapabilities?.rightSidebarTabs?.length && list;
    }, 'session plugin registration');
    assert.equal(plugins['dsh-grind'].panelId, 'diagnostic-tutor-board');
    assert.equal(plugins['dsh-context'].panelId, 'dsh-context');
    assert.equal(plugins['@zseven-w/dsh-openpencil'].panelId, undefined);
    await learn.click();
    return board('grind');
  });
  await step('DSH-Grind · 插件详情直接进入同一面板', async () => {
    await button(page, '新建任务').first().click();
    await button(page, '设置').first().click();
    await button(page, '插件').first().click();
    await page.getByText('DSH-Grind', { exact: true }).last().click();
    const open = button(page, '打开面板').first();
    await open.waitFor();
    assert.equal(await button(page, '在 DSH 打开').count(), 0);
    await capture(page, 'grind-detail');
    await open.click();
    return board('grind-detail-open');
  });
  await step('DSH-Grind · 热停用撤销入口，重新启用后恢复唯一入口', async () => {
    assert.equal((await toggle(false)).ok, true);
    await learn.waitFor({ state: 'detached' });
    await page.locator('webview:visible').waitFor({ state: 'detached' });
    assert.equal((await inspect())['dsh-grind'].panelId, undefined);
    assert.equal((await toggle(true)).ok, true);
    await learn.waitFor({ timeout: 30_000 });
    assert.equal(await learn.count(), 1);
    await learn.click();
    const result = await board('grind-reenabled');
    assert.equal(model.calls.length, 0);
    return result;
  });
  await step('DSH-Grind · 工作台空闲释放后重新发现插件', async () => {
    await button(page, '新建任务').first().click();
    await page.evaluate(() => window.electron.dshHost.workbench.releaseIdlePreview());
    await until(() => !desktop.native(), 'idle client closed');
    assert.equal((await toggle(false)).ok, true);
    await learn.waitFor({ state: 'detached' });
    assert.equal((await toggle(true)).ok, true);
    await learn.waitFor({ timeout: 30_000 });
    await learn.click();
    return board('grind-after-idle');
  });
}

module.exports = { verifyCatalog };
