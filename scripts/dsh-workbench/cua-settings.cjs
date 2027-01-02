const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { button, currentTask, waitMounted } = require('./sessions.cjs');

async function openCard({ page }) {
  await button(page, '设置').first().click();
  await button(page, '插件').first().click();
  const card = page.locator('[data-builtin-cua]');
  await card.waitFor();
  const toggle = card.getByRole('switch', { name: '电脑操作' });
  await until(() => toggle.isEnabled(), 'editable Computer Use settings');
  return { card, toggle };
}

async function closeCard({ page }) {
  await page.keyboard.press('Escape');
  await page.locator('[data-builtin-cua]').waitFor({ state: 'hidden' });
}

// Drive the actual upstream permission component, without calling its RPCs
// directly or giving the conversation webview permission-management access.
async function revokeCountLab(desktop, capture) {
  const { app, page } = desktop;
  const { card } = await openCard(desktop);
  await button(card, '管理权限').click();
  const guest = card.locator('webview');
  await guest.waitFor();
  const id = await until(() => guest.evaluate(node => {
    try { return node.getWebContentsId(); } catch { return null; }
  }), 'permission webview');
  const inspect = action => app.evaluate(async ({ webContents }, { id, action }) => {
    const wc = webContents.fromId(id);
    if (!wc || wc.getType() !== 'webview') return null;
    return wc.executeJavaScript('(' + function inspectPanel(action) {
      const panel = document.querySelector('[data-cua-settings]');
      if (!panel || panel.getAttribute('aria-busy') === 'true') return null;
      const revoke = [...panel.querySelectorAll('button')].find(el => el.innerText === '再次询问');
      const saved = panel.innerText.includes('CountLab');
      if (action === 'revoke' && saved && revoke && !revoke.disabled) revoke.click();
      return {
        system: panel.innerText.includes('辅助功能') && panel.innerText.includes('屏幕录制'),
        saved, available: !!revoke, input: panel.innerText.includes('允许请求使用系统鼠标和键盘'),
      };
    } + ')(' + JSON.stringify(action) + ')');
  }, { id, action });
  await until(async () => {
    const result = await inspect('status');
    return result?.saved && result.available && result.input && result.system;
  }, 'official system, input and app permission controls');
  await card.scrollIntoViewIfNeeded();
  await capture(page, 'builtin-permissions', id);
  await inspect('revoke');
  await until(async () => (await inspect('status'))?.saved === false, 'saved permission removed');
  await closeCard(desktop);
}

async function verifyToggle({ desktop, relaunch, step, model, capture }) {
  const change = async (d, before) => {
    const { card, toggle } = await openCard(d);
    assert.equal(await toggle.getAttribute('aria-checked'), String(before));
    assert.equal(await card.locator('[data-cua-preview-issue]').count(), 0);
    await toggle.click();
    await until(async () => await toggle.isEnabled() && (await toggle.getAttribute('aria-checked')) !== String(before),
      'confirmed live toggle');
    assert.equal(await card.getByText('管理权限').count(), Number(!before));
    await capture(d.page, before ? 'builtin-off' : 'builtin-on');
    await closeCard(d);
  };
  const discovery = async (d, prompt, expected) => {
    const start = model.calls.length;
    // A stale model or resumed conversation may still attempt this removed capability.
    model.reply(call => call.tools.some(t => t.name === 'lobster_enable_tools'),
      { tool: 'lobster_enable_tools', args: { capabilities: ['computer-use'] } });
    await d.send(prompt);
    await until(() => model.calls.length > start && currentTask(d, prompt)?.status === 'completed', prompt, 40000);
    const tools = new Set(model.calls.slice(start).flatMap(call => call.tools.map(t => t.name)));
    assert.equal(tools.has('cua_run_code'), expected);
    assert(![...tools].some(name => name.startsWith('mcp__computer-use__')));
    for (const call of model.calls.slice(start)) {
      const menu = call.tools.filter(tool => tool.name === 'lobster_enable_tools');
      assert(!JSON.stringify(menu).includes('computer-use'));
    }
  };
  await step('A6 · 插件页关闭后两种工具都不再可用', async () => {
    await change(desktop, true);
    await button(desktop.page.getByRole('complementary'), '新建任务').first().click();
    await discovery(desktop, 'WB disabled Computer Use', false);
  });
  const title = 'WB enabled Computer Use';
  const d = await relaunch(null, { cua: true });
  await step('A6 · 重启保留关闭，再开启仅提供官方工具', async () => {
    await change(d, false);
    await discovery(d, title, true);
  });
  await step('A6 · 按需读取接口说明，保留完整规则，重复请求去重', async () => {
    const nativeChat = await d.page.evaluate(() => window.electron.dshHost.nativeChat);
    const client = nativeChat ? d.page : await waitMounted(d, title);
    const start = model.calls.length;
    const official = call => call.tools.some(tool => tool.name === 'cua_run_code');
    const guide = { tool: 'skill', args: { name: 'computer-use' } };
    model.reply(official, guide);
    model.reply(official, {
      tool: 'cua_run_code',
      args: { code: "inspect(await cua.reference('keyboard'))", description: '读取输入接口说明' },
    });
    model.reply(official, guide);
    await d.send('WB 读取操作说明');
    const welcome = nativeChat ? client.locator('.cowork-question-dock').getByText('知道了', { exact: true })
      : client.getByRole('button', { name: /^知道了/ });
    await until(async () => {
      if (await welcome.isVisible()) await welcome.click();
      return model.calls.length >= start + 4 && currentTask(d, title)?.status === 'completed';
    }, 'on-demand CUA guide', 40000);
    const rules = fs.readFileSync(path.join(__dirname,
      '../../vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-cua/assets/computer-use.md'), 'utf8').trimEnd();
    const results = model.calls.at(-1).messages.filter(m => m.role === 'tool' || m.type === 'function_call_output');
    const [first, keyboard, repeated] = results.slice(-3).map(m => m.content ?? m.output);
    assert(first.includes(rules) && first.includes('cua.reference') && !first.includes('pressKey('));
    assert(keyboard.includes('pressKey('));
    assert(repeated.includes('already present'));
    return { first: first.length, keyboard: keyboard.length, repeated: repeated.length, fullRules: true };
  });
  await step('A6 · 单独停用预览仍可管理电脑操作，设置页明确说明原因', async () => {
    const previous = process.env.LOBSTERAI_DSH_CAST;
    try {
      process.env.LOBSTERAI_DSH_CAST = '0';
      const disabled = await relaunch(null, { cua: true });
      const { card, toggle } = await openCard(disabled);
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
      assert.match(await card.locator('[data-cua-preview-issue]').innerText(), /关闭实时预览/);
      assert.equal(await button(card, '管理权限').count(), 1);
      await capture(disabled.page, 'builtin-preview-disabled');
      await closeCard(disabled);
    } finally {
      if (previous === undefined) delete process.env.LOBSTERAI_DSH_CAST;
      else process.env.LOBSTERAI_DSH_CAST = previous;
    }
  });
}

module.exports = { revokeCountLab, verifyToggle };
