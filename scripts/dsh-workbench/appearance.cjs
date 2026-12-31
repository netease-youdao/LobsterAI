const assert = require('node:assert/strict');
const { surface, toggle } = require('./artifact-ui.cjs');
const { until } = require('./desktop.cjs');
const { button, currentTask, waitMounted } = require('./sessions.cjs');

const skinName = 'WB Custom';
const palette = {
  canvas: '#12090b', panel: '#1d0d10', panelRaised: '#2a1216',
  accent: '#e5b941', accentForeground: '#160b0d', accentAlt: '#d85a45',
  foreground: '#f7eee8', muted: '#c7aaa5', border: '#745126',
};

function readAppearance() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  return {
    lang: root.lang, theme: root.dataset.theme, dark: root.classList.contains('dark'),
    base: style.getPropertyValue('--lobster-background').trim(),
    text: style.getPropertyValue('--lobster-text-primary').trim(),
  };
}

async function prepareSkin(profile) {
  const path = require('node:path');
  const outfile = path.join(profile.dir, 'skin-store.cjs');
  await require('esbuild').build({
    entryPoints: [path.resolve('src/main/skins/skinStore.ts')], outfile, platform: 'node', bundle: true,
  });
  const { SkinStore } = require(outfile);
  const store = new SkinStore({ rootDir: path.join(profile.dir, 'skins') });
  const { id } = await store.createDraft({
    name: skinName, presentation: { mode: 'immersive_shell', preferredAppearance: 'dark', palette },
  });
  await store.registerAsset({
    skinId: id, slot: 'workspace.backdrop', source: path.resolve('src/renderer/assets/startup-credit-action.png'),
  });
}

async function verifyAppearance({ desktop, model, step, capture }) {
  const { app, page, input, send, native } = desktop;
  const title = 'WB 主题与输入';
  const draft = '保留中文输入草稿';
  const settings = page.locator('[data-skin-settings]');
  const tiles = settings.locator('button:has(svg[viewBox="0 0 80 48"])');
  const selectTheme = async index => {
    const tile = tiles.nth(index);
    await tile.click();
    // Skin deactivation can publish aria-pressed=false before the queued
    // theme selection finishes. Tiles stay disabled through both operations.
    // Use the normal settings deadline for persistence. The 5s rendering
    // checks start once we know which theme was actually saved.
    await until(() => tile.isEnabled(), 'theme saved');
  };
  const zoom = value => app.evaluate(({ BrowserWindow }, { url, value }) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    owner.webContents.setZoomFactor(value);
  }, { url: page.url(), value });
  const check = async (english, factor, custom = false) => {
    await zoom(factor);
    const client = await waitMounted(desktop, title);
    const expected = await page.evaluate(readAppearance);
    expected.lang = english ? 'en' : 'zh';
    if (custom) {
      assert.equal(expected.dark, true);
      expected.base = palette.canvas;
      expected.text = palette.foreground;
    }
    await client.waitForFunction(({ base, text, dark }) => {
      const body = document.body;
      const style = getComputedStyle(body);
      return body.hasAttribute('data-ds-dark-theme') === dark
        && style.getPropertyValue('--lob-background').trim() === base
        && style.getPropertyValue('--lob-text').trim() === text;
    }, expected, { timeout: 5000 });
    const panel = button(client, english ? 'Show preview panel' : '打开预览面板');
    await panel.first().waitFor();
    await client.getByText(english ? 'Chat' : '对话', { exact: true }).filter({ visible: true }).first().waitFor();
    await until(() => app.evaluate(({ BrowserWindow }, { url, value }) => {
      const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
      const active = owner.contentView.children.find(view => view.getVisible() && view.webContents?.getURL().startsWith('http:'));
      if (!active) return false;
      const { x, width, y, height } = active.getBounds();
      return Math.abs(active.webContents.getZoomFactor() - value) < 0.005
        && width > 300 && height > 100 && x + width <= owner.getContentBounds().width + 1
        && y + height <= owner.getContentBounds().height + 1;
    }, { url: page.url(), value: factor }), 'matching zoom ' + factor, 4000);
    if (custom || factor === 1) {
      await panel.first().click();
      const guest = await surface(page);
      await button(guest, english ? 'New document' : '新建文档').first().waitFor();
      await guest.waitForFunction(({ theme, dark, base, text, lang }) => {
        const root = document.documentElement;
        const style = getComputedStyle(root);
        return root.lang === lang && root.dataset.theme === theme && root.classList.contains('dark') === dark
          && style.getPropertyValue('--lobster-background').trim() === base
          && style.getPropertyValue('--lobster-text-primary').trim() === text;
      }, expected, { timeout: 5000 }).catch(async error => {
        const actual = await guest.evaluate(readAppearance);
        const desktop = await page.evaluate(readAppearance);
        throw new Error('Guide appearance mismatch ' + JSON.stringify({ expected, actual, desktop }), { cause: error });
      });
      await until(() => app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows().some(win =>
        win.contentView.children.some(v => v.getVisible() && v.webContents?.getURL().includes('artifact-surface.html')
          && Math.abs(v.webContents.getZoomFactor() - zoom) < 0.005)), factor), 'guide zoom ' + factor, 5000);
      if (custom && factor === 1) await capture(guest, 'guide-custom-' + (english ? 'en' : 'zh'));
      await toggle(client).click();
      await panel.first().waitFor();
    }
    await input().focus();
    assert(await input().evaluate(n => n === document.activeElement));
    assert.equal(await input().inputValue(), draft);
    return expected.theme;
  };
  await send(title);
  await until(() => currentTask(desktop, title)?.status === 'completed', title);
  await waitMounted(desktop, title);
  await input().fill(draft);
  for (const english of [false, true]) {
    let firstTheme;
    await step('A1 · ' + (english ? '英文' : '中文') + '全部内置主题、缩放和输入焦点', async () => {
      const visited = new Set();
      const scales = [0.9, 1.2, 1];
      if (english) {
        await button(page, '设置').first().click();
        await button(settings, '通用').first().click();
        await settings.locator('#language').click();
        await settings.getByText('English', { exact: true }).first().click();
        await button(settings, 'Appearance').first().waitFor();
        await page.keyboard.press('Escape');
        await settings.waitFor({ state: 'hidden' });
      }
      let count = 0;
      for (let index = 0; index === 0 || index < count; index++) {
        await button(page, english ? 'Settings' : '设置').first().click();
        await button(settings, english ? 'Appearance' : '外观').first().click();
        await tiles.first().waitFor();
        count = await tiles.count();
        assert(count >= 14);
        await selectTheme(index);
        await page.keyboard.press('Escape');
        await settings.waitFor({ state: 'hidden' });
        const theme = await check(english, scales[0]);
        if (index === 0) firstTheme = theme;
        for (const factor of scales.slice(1)) assert.equal(await check(english, factor), theme);
        visited.add(theme);
        if (theme === 'ocean' || theme === 'paper') await capture(native(), theme + (english ? '-en' : '-zh'));
      }
      assert.equal(visited.size, count);
      assert.equal(model.calls.length, 1);
      const skins = await page.evaluate(() => window.electron.skin.list());
      assert(skins.success, skins.error);
      assert.equal(skins.skins.length, 1);
      return { themes: [...visited], scales, combinations: count * scales.length };
    });
    await step('A1 · ' + (english ? '英文' : '中文') + '自定义皮肤配色和切回内置主题', async () => {
      const openAppearance = async () => {
        await button(page, english ? 'Settings' : '设置').first().click();
        await button(settings, english ? 'Appearance' : '外观').first().click();
      };
      await openAppearance();
      const activate = settings.locator('article button[aria-pressed]').filter({ visible: true }).first();
      assert((await activate.getAttribute('aria-label')).includes(skinName));
      const applyStart = performance.now();
      await activate.click();
      await until(() => activate.getAttribute('aria-pressed').then(v => v === 'true'), 'skin applied');
      await until(() => activate.isEnabled(), 'skin saved');
      const applyMs = Math.round(performance.now() - applyStart);
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      const scales = [0.9, 1.2, 1];
      for (const factor of scales) await check(english, factor, true);
      await capture(native(), 'custom-' + (english ? 'en' : 'zh'));
      await openAppearance();
      const restoreStart = performance.now();
      await selectTheme(0);
      await until(() => activate.getAttribute('aria-pressed').then(v => v === 'false'), 'skin cleared');
      const restoreMs = Math.round(performance.now() - restoreStart);
      await page.keyboard.press('Escape');
      await settings.waitFor({ state: 'hidden' });
      assert.equal(await check(english, 1), firstTheme, 'restored the selected built-in theme');
      assert.equal(model.calls.length, 1);
      return { name: skinName, scales, combinations: scales.length, applyMs, restoreMs };
    });
  }
}

module.exports = { prepareSkin, verifyAppearance };
