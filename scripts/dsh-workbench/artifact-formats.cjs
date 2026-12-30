'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');
const { surface, title: tabTitle } = require('./artifact-ui.cjs');

const task = 'WB 文件格式与崩溃恢复';
const other = 'WB 无文件的历史';
const marker = '[data-artifact-new-tab]';
const doc = '[data-artifact-tab-body]';
const suffix = '/artifact-surface.html';

async function fixtures({ app, page }, cwd) {
  const files = {
    '摘录.txt': 'WorkbenchPlain42',
    '例子.js': 'const workbenchCode42 = 42;',
    '数据.json': '{"jsonProbe42":42}',
    '网页.html': '<!doctype html><meta charset="utf-8"><h1>Web content</h1><button onclick="this.textContent=\'HTML42\'">运行</button>',
    '图片.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="90"><text x="5" y="28">Vector42</text></svg>',
    '恢复.md': '# Restart42\n',
    '数据.csv': 'Title,Count\nProbe,42\n',
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), text);
  fs.copyFileSync(path.join(__dirname, '../../build/icons/png/256x256.png'), path.join(cwd, '图片.png'));
  // Use Chromium to make local fixtures. No downloads or external encoders.
  const pdf = await app.evaluate(async ({ BrowserWindow }) => {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, focusOnNavigation: false } });
    try {
      await win.loadURL('data:text/html,<h1>PdfProbe42</h1>');
      return (await win.webContents.printToPDF({})).toString('base64');
    } finally { win.destroy(); }
  });
  fs.writeFileSync(path.join(cwd, '阅读.pdf'), Buffer.from(pdf, 'base64'));
  const webm = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    const recorded = new Promise((resolve, reject) => {
      recorder.onerror = reject;
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onstop = resolve;
    });
    recorder.start();
    for (let i = 0; i < 14; i++) {
      context.fillStyle = i % 2 ? '#126644' : '#197445';
      context.fillRect(0, 0, 160, 90);
      await new Promise(resolve => setTimeout(resolve, 90));
    }
    recorder.stop();
    await recorded;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  assert(webm.length > 100);
  fs.writeFileSync(path.join(cwd, '视频.webm'), Buffer.from(webm));
}

async function verifyFormats({ desktop, model, step: verify, profile, capture }) {
  const failures = [];
  // Keep independent file cases running and preserve the failed row, capture
  // and exception for each. Never count a partial format run as passing.
  const step = async (name, action) => {
    for (const p of desktop.pages().filter(p => p.url().includes(suffix))) p.setDefaultTimeout(12000);
    try { await verify(name, action); }
    catch (error) {
      failures.push(error);
      console.error(name, error);
      await capture(desktop.page, 'format-main-' + failures.length).catch(() => {});
      if (desktop.native()) await capture(desktop.native(), 'format-conversation-' + failures.length).catch(() => {});
      for (const p of desktop.pages().filter(p => p.url().includes(suffix))) {
        await capture(p, 'format-failure-' + failures.length).catch(() => {});
      }
    }
  };
  const { page, send, app, errors } = desktop;
  app.on('console', event => {
    if (/^\[DshWorkbench\] (Fallback|Mounted)/.test(event.text())) console.log(event.text());
  });
  const home = async () => {
    await button(page.getByRole('tree'), '新建任务').last().click();
    await page.locator('[data-home-artifact-panel-toggle]').waitFor();
  };
  const select = async title => {
    await session(page, title).first().click();
    return waitMounted(desktop, title);
  };
  const visibleSurfaces = () => app.evaluate(({ BrowserWindow }, suffix) => BrowserWindow.getAllWindows().flatMap(w =>
    w.contentView.children.filter(v => v.getVisible() && v.webContents?.getURL().includes(suffix))
      .map(v => v.webContents.id)), suffix);
  let client;
  await verify('U1 / U3 · 创建两条带历史的独立任务', async () => {
    await fixtures(desktop, profile.cwd);
    for (const title of [task, other]) {
      await send(title);
      await until(() => currentTask(desktop, title)?.status === 'completed', title, 60000);
      await waitMounted(desktop, title);
      await home();
    }
    client = await select(task);
    await button(client, '打开预览面板').first().click();
    await surface(page);
  });
  const open = async name => {
    const tree = tabTitle(client, /^文件$|^Files$/).first();
    if (await tree.count()) await tree.click();
    else await button((await surface(page)).locator(marker), '文件').first().click();
    const files = await surface(page, 'text="' + name + '"');
    await files.getByText(name, { exact: true }).first().click();
    if (name.endsWith('.html')) return surface(page, '[data-artifact-surface="lobster-browser"]');
    await tabTitle(client, name).first().waitFor({ state: 'attached' });
    const guest = await surface(page, doc);
    await until(async () => (await visibleSurfaces()).length === 1, 'one visible surface');
    return guest;
  };
  for (const [name, text] of [['摘录.txt', 'WorkbenchPlain42'], ['例子.js', 'workbenchCode42'], ['数据.json', 'jsonProbe42']]) {
    await step('U3 · ' + name, async () => {
      const guest = await open(name);
      await guest.locator(doc).getByText(text, { exact: false }).first().waitFor({ timeout: 10000 });
    });
  }
  await step('U3 · HTML 事件和页面隔离', async () => {
    const guest = await open('网页.html');
    // Workspace HTML opens in a sandboxed webview, inline HTML in an iframe.
    await until(() => app.evaluate(async ({ webContents }) => {
      const web = webContents.getAllWebContents().find(w => w.getType() === 'webview');
      if (!web || web.isLoading()) return false;
      return web.executeJavaScript('(' + function verify() {
        if (window.electron || window.artifactSurfaceGuest || !document.body.innerText.includes('Web content')) return false;
        const run = document.querySelector('button');
        run.click();
        return run.innerText === 'HTML42';
      }.toString() + ')()');
    }), 'interactive local HTML without desktop privileges', 12000);
    await capture(guest, 'html');
  });
  await step('U3 · SVG 矢量内容', async () => {
    const guest = await open('图片.svg');
    await guest.locator('svg text').filter({ hasText: 'Vector42' }).first().waitFor({ timeout: 10000 });
  });
  await step('U3 · PDF 渲染与文本层', async () => {
    const guest = await open('阅读.pdf');
    await guest.locator('[data-pdf-page="1"] canvas').first().waitFor();
    await guest.locator('.lobster-pdf-text-layer').filter({ hasText: 'PdfProbe42' }).first().waitFor();
    await capture(guest, 'pdf');
  });
  await step('U3 · CSV 内容、编码和工作表', async () => {
    const guest = await open('数据.csv');
    const sheet = guest.locator(doc);
    await sheet.getByText('Probe', { exact: true }).first().waitFor();
    await sheet.getByText('42', { exact: true }).first().waitFor();
    await sheet.getByRole('tab', { name: 'Sheet1' }).waitFor();
    await sheet.getByRole('combobox').first().selectOption({ index: 1 });
    await sheet.getByText('Probe', { exact: true }).first().waitFor();
    await capture(guest, 'csv');
  });
  await step('U3 · 视频解码、播放和暂停', async () => {
    const guest = await open('视频.webm');
    const video = guest.locator('video').first();
    await video.waitFor({ timeout: 8000 });
    assert.match(await video.getAttribute('src'), /^localfile:\/\/local\//);
    await video.evaluate(el => { el.muted = true; return el.play(); });
    await until(() => video.evaluate(el => el.currentTime > 0.1 && el.videoWidth === 160), 'decoded frames', 5000);
    assert(await video.evaluate(el => { el.pause(); return el.paused; }));
  });
  await step('U3 · 图片标记、撤销和重做', async () => {
    const guest = await open('图片.png');
    const tools = guest.getByRole('toolbar', { name: '编辑工具' });
    await button(tools, '涂画').click();
    const image = guest.locator(doc + ' [role=img][tabindex="0"]').first();
    const { x, y, width, height } = await image.boundingBox();
    await guest.mouse.move(x + width / 3, y + height / 3);
    await guest.mouse.down();
    await guest.mouse.move(x + 2 * width / 3, y + 2 * height / 3, { steps: 12 });
    await guest.mouse.up();
    await button(guest, '撤销').last().click();
    await button(guest, '重做').last().click();
    await capture(guest, 'marked-image');
  });
  await step('U3 / U7 · 内嵌浏览器标注回填、清空和页面权限', async () => {
    const url = model.url + '/article';
    model.streams.set('GET /article', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<title>标注练习</title><h1 style="margin:20px;padding:18px">Sample heading</h1>');
    });
    await button(client, '新标签页').first().click();
    const guide = await surface(page);
    const query = guide.locator(marker + ' input').first();
    await query.fill(url);
    await until(() => query.inputValue().then(value => value === url), 'pending address', 2000);
    await query.press('Enter');
    const browser = await surface(page, '[data-artifact-surface="lobster-browser"]');
    const find = () => app.evaluate(async ({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === url);
      if (!guest || guest.isLoading()) return false;
      return guest.executeJavaScript('!!document.querySelector("h1") && !window.electron && !window.artifactSurfaceGuest');
    }, url);
    await until(find, 'isolated browser page', 10000);
    await button(browser, '选择网页元素以提问或请求修改').first().click();
    await browser.getByText('选择元素中', { exact: true }).first().waitFor();
    await app.evaluate(async ({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === url);
      guest.focus();
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
        guest.sendInputEvent({ type, x: 72, y: 45, button: 'left', clickCount: 1 });
      }
    }, url);
    await until(() => app.evaluate(({ webContents }, url) =>
      webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === url)
        ?.executeJavaScript('document.activeElement !== document.body'), url), 'comment editor', 5000);
    await app.evaluate(async ({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === url);
      await guest.insertText('核对标题42');
      for (const type of ['keyDown', 'keyUp']) {
        guest.sendInputEvent({ type, keyCode: 'Return', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] });
      }
    }, url);
    const badge = page.getByText('1 条注释', { exact: true }).first();
    await badge.click();
    await page.getByText('核对标题42').first().waitFor();
    await capture(page, 'annotation');
    await page.keyboard.press('Escape');
    await button(page, '清空浏览器注释').first().click();
    await badge.waitFor({ state: 'hidden' });
  });
  await step('U3 / U5 · 切换任务，Markdown 未保存时终止预览进程并恢复正文', async () => {
    const guest = await open('恢复.md');
    const editor = guest.locator(doc + ' [contenteditable=true]').first();
    await editor.getByText('Restart42', { exact: false }).first().waitFor();
    await select(other);
    await until(async () => !(await visibleSurfaces()).length, 'no leaked files');
    client = await select(task);
    await until(async () => (await visibleSurfaces()).length === 1, 'restored file');
    await editor.click();
    await guest.keyboard.press('End');
    await guest.keyboard.insertText('Draft42');
    await until(() => guest.evaluate(() => Object.entries(localStorage)
      .some(([k, v]) => k.startsWith('lobster:markdown-draft:') && v.includes('Draft42'))), 'persistent draft', 2000);
    const file = path.join(profile.cwd, '恢复.md');
    assert(!fs.readFileSync(file, 'utf8').includes('Draft42'));
    const [id] = await visibleSurfaces();
    assert(await app.evaluate(({ webContents }, { id, suffix }) => {
      const child = webContents.fromId(id);
      if (!child?.getURL().includes(suffix) || webContents.getAllWebContents().some(w =>
        w !== child && child.getOSProcessId() === w.getOSProcessId())) return false;
      child.forcefullyCrashRenderer();
      return true;
    }, { id, suffix }));
    await until(async () => (await visibleSurfaces()).some(active => active !== id), 'new renderer', 15000);
    if (errors[0] === 'Renderer exited') errors.shift();
    const restored = await surface(page, doc + ' [contenteditable=true]');
    assert.notEqual(restored, guest);
    const recovered = restored.locator(doc + ' [contenteditable=true]').first();
    await recovered.filter({ hasText: 'Draft42' }).waitFor();
    await recovered.click();
    await restored.keyboard.press('ControlOrMeta+s');
    await until(() => fs.readFileSync(file, 'utf8').includes('Draft42'), 'saved recovered edit');
    await capture(restored, 'recovered-markdown');
    assert.equal(model.calls.length, 2);
  });
  await step('U3 / U7 · AgentBrowser 导航、后退、前进、刷新和任务隔离', async () => {
    const sessionId = currentTask(desktop, task).id;
    assert.equal(await page.getByText('工作台加载失败，已保留当前对话。').count(), 0);
    const urls = ['alpha', 'beta'].map(name => model.url + '/agent-' + name);
    let requests = 0;
    for (const url of urls) {
      model.streams.set('GET ' + new URL(url).pathname, (_req, res) => {
        requests++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<title>Agent page</title><h1>Agent42</h1>');
      });
    }
    // Start at the same session-scoped boundary used by the agent, then
    // operate the address bar and controls from the DSH tab itself.
    const result = await page.evaluate(request => window.electron.openclaw.browser.navigateHost(request),
      { sessionId, url: urls[0] });
    assert(result.success, JSON.stringify(result));
    const address = client.locator('.lob-rs-browser-input:visible').first();
    await address.waitFor({ timeout: 8000 });
    const pages = () => app.evaluate(({ BrowserWindow }, urls) => BrowserWindow.getAllWindows().flatMap(win =>
      win.contentView.children.filter(view => view.getVisible() && urls.includes(view.webContents?.getURL()))
        .map(view => view.webContents.getURL())), urls);
    const at = url => until(async () => (await pages())[0] === url, 'agent page ' + url, 8000);
    await at(urls[0]);
    await address.fill(urls[1]);
    await address.press('Enter');
    await at(urls[1]);
    const controls = client.locator('.lob-rs-browser-bar:visible button');
    await controls.nth(0).click();
    await at(urls[0]);
    await controls.nth(1).click();
    await at(urls[1]);
    const beforeReload = requests;
    await controls.nth(2).click();
    await until(() => requests > beforeReload, 'agent page reload', 5000);
    await at(urls[1]);
    await capture(client, 'agent-browser');
    await select(other);
    await until(async () => !(await pages()).length, 'hidden browser in unrelated session');
    client = await select(task);
    await at(urls[1]);
    assert.equal(model.calls.length, 2);
  });
  if (failures.length) throw new AggregateError(failures, 'Artifact format checks failed');
}
module.exports = { verifyFormats };
