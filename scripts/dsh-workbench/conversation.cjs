'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { seed, titles } = require('./performance.cjs');
const { verifySubmission } = require('./submission.cjs');
const { observeTranscriptImage, inspectTranscriptImage } = require('./transcriptImage.cjs');
const { button, session, transcript, waitMounted } = require('./sessions.cjs');

const [title, other] = titles;
const findKey = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
const draft = '下周二确认第二版';

async function locate(page, index) {
  const expected = title + ' 文档核对 ' + index;
  await page.waitForFunction(expected => {
    const active = CSS.highlights.get('cowork-conversation-search-active');
    const match = active?.values().next().value;
    if (!match?.startContainer.textContent.includes(expected)) return false;
    const { top, bottom } = match.getBoundingClientRect();
    const area = document.querySelector('[data-workbench-transcript]').getBoundingClientRect();
    return top >= area.top && bottom <= area.bottom && bottom > top;
  }, expected);
}

async function checkSearch({ desktop, capture }, source, name, preview) {
  const { page, input } = desktop;
  if (source === page) await input().focus();
  await source.keyboard.press(findKey);
  const search = page.getByPlaceholder('搜索当前对话…');
  await search.waitFor();
  await page.waitForFunction(() => document.activeElement.placeholder === '搜索当前对话…');
  assert.equal(await transcript(page).evaluate(n => n.inert), false);
  await page.keyboard.insertText('文档核对');
  assert.equal(await search.inputValue(), '文档核对');
  await locate(page, 1);
  await search.press('Enter');
  await locate(page, 2);
  const searchBox = await page.getByRole('search').boundingBox();
  assert(searchBox?.width > 200 && searchBox.height > 48);
  await capture(page, name);
  await search.press('Shift+Enter');
  await locate(page, 1);
  await search.fill('另一个任务独有的内容 ' + other);
  await page.getByText('0 / 0 个结果', { exact: true }).waitFor();
  assert(await button(page, '下一个结果').isDisabled());
  await search.press('Escape');
  await search.waitFor({ state: 'detached' });
  if (preview) await waitMounted(desktop, title);
  assert.equal(await input().inputValue(), draft);
  return { matches: [1, 2, 1], draft: true, searchBox };
}

async function checkDelayedHeader(context, client) {
  const { page, input } = context.desktop;
  // Hold the real header inert past the search component's first frame.
  // Never focus the search box from the test. The shortcut must do that.
  await page.evaluate(() => {
    const header = document.querySelector('[data-session-header-left]');
    if (!header?.inert) throw Error('Expected the preview to own the header');
    window.searchBlockedFrames = 0;
    const hold = new MutationObserver(() => {
      if (header.inert || !header.querySelector('[data-cowork-conversation-search]')) return;
      hold.disconnect();
      header.inert = true;
      const tick = () => {
        if (++window.searchBlockedFrames < 4) requestAnimationFrame(tick);
        else header.inert = false;
      };
      requestAnimationFrame(tick);
    });
    hold.observe(header, { attributes: true, attributeFilter: ['inert'], childList: true, subtree: true });
  });
  const result = await checkSearch(context, client, 'find-delayed', true);
  const blockedFrames = await page.evaluate(() => window.searchBlockedFrames);
  assert.equal(blockedFrames, 4);
  await client.keyboard.press('ControlOrMeta+l');
  await until(() => input().evaluate(el => document.activeElement === el), 'focus composer after search');
  assert.equal(await input().inputValue(), draft);
  return { ...result, blockedFrames };
}

// Redirect only the OS save dialog. Let the real capture, encoding, IPC and
// filesystem handlers export the complete transcript to the disposable profile.
async function exportsForSession({ desktop, profile, capture }, preview) {
  const { app, page } = desktop;
  await app.evaluate(({ dialog }, root) => {
    dialog.showSaveDialog = async (...args) => {
      const extension = args.at(-1).defaultPath.split('.').pop();
      if (!['png', 'md', 'json'].includes(extension)) return { canceled: true };
      return { canceled: false, filePath: root + '/export.' + extension };
    };
  }, profile.cwd);
  const result = {};
  for (const [format, ext] of [['Markdown', 'md'], ['JSON', 'json'], ['图片', 'png']]) {
    const task = session(page, title).first();
    await task.hover();
    await button(task, '更多操作').click();
    await page.getByRole('menuitem', { name: '分享' }).click();
    const dialog = page.getByRole('dialog', { name: '导出为' });
    await dialog.waitFor();
    await until(() => transcript(page).evaluate(n => !n.inert), 'uncovered export dialog');
    if (ext === 'md') {
      await dialog.evaluate(async el => {
        await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished));
      });
      const card = dialog.locator('.modal-content');
      const screenshot = await capture(page, 'share');
      result.share = await card.evaluate(async (element, data) => {
        const box = element.getBoundingClientRect();
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        // Leave out rounded corners and translucent edges over the two transcripts.
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(box.width) - 32;
        canvas.height = Math.floor(box.height) - 32;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, -Math.round(box.left) - 16, -Math.round(box.top) - 16);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const hash = await crypto.subtle.digest('SHA-256', pixels);
        return { width: canvas.width, height: canvas.height, digest: new Uint8Array(hash).toHex() };
      }, screenshot.toString('base64'));
    }
    // The path can exist after the first chunk of fs.promises.writeFile.
    // Observe a fresh completion for each click, including the two text exports
    // that show the same toast. Do not decode the PNG while it is being written.
    await page.evaluate(expected => {
      window.workbenchExportSaved = false;
      const saved = ({ detail }) => {
        if (detail?.message !== expected || typeof detail.onAction !== 'function') return;
        window.removeEventListener('app:showToast', saved);
        window.workbenchExportSaved = true;
      };
      window.addEventListener('app:showToast', saved);
    }, ext === 'png' ? '图片导出成功' : '导出成功');
    const stop = ext === 'png' && await observeTranscriptImage(desktop, preview);
    let frames;
    try {
      await dialog.getByRole('button', { name: new RegExp('^' + format) }).click();
      await page.waitForFunction(() => window.workbenchExportSaved, undefined, { timeout: 30_000 });
    } finally {
      if (stop) frames = await stop();
    }
    const file = path.join(profile.cwd, 'export.' + ext);
    const bytes = fs.readFileSync(file);
    result[ext] = bytes.length;
    if (ext === 'png') {
      result.image = { ...await inspectTranscriptImage(app, file, bytes), ...frames };
      assert.equal(frames.replayed, preview ? 2 : 0);
      assert(frames.notices.hidden > 0 && frames.notices.visible === 0, JSON.stringify(frames.notices));
      await page.getByText('图片导出成功', { exact: true }).waitFor();
    } else {
      const content = bytes.toString('utf8');
      assert(!content.includes(other) && !content.includes(draft));
      for (let i = 1; i <= 8; i++) {
        assert(content.includes(title + ' 第 ' + i + ' 轮'), 'Missing turn ' + i + ' in ' + ext);
      }
      assert(content.includes(title + ' 末轮内容'));
      if (ext === 'json') {
        const parsed = JSON.parse(content);
        assert.equal(parsed.title, title);
        for (const type of ['user', 'assistant']) assert.equal(parsed.messages.filter(m => m.type === type).length, 8);
      }
    }
  }
  return result;
}

async function verifyConversation(context, preview) {
  const { desktop, step, capture, model } = context;
  const { page, input } = desktop;
  await step('A1 · 两条八轮长会话', () => seed(context, { mountFirstTurn: preview }));
  assert.equal(model.calls.length, 16);
  const open = async name => {
    await session(page, name).first().click();
    const client = preview ? await waitMounted(desktop, name) : page;
    await client.getByText(name + ' 末轮内容', { exact: false }).first().waitFor();
    return client;
  };
  const client = await open(title);
  const prompt = title + ' 文档核对 2';
  const reading = client.getByText(prompt, { exact: true }).first();
  const readingTop = () => reading.evaluate(element => element.getBoundingClientRect().top);
  await step('A1 · 轮次跳转和消息复制', async () => {
    await button(client, preview ? '跳转到第 3 轮' : '第 3 / 8 轮').click();
    await until(async () => {
      const top = await readingTop();
      return top > 30 && top < 530;
    }, 'third turn in viewport');
    await capture(client, 'turn-three');
    if (preview) {
      // Capture the copy payload without changing the user's system clipboard.
      await client.evaluate(() => {
        window.copiedMessages = [];
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true, value: async text => { window.copiedMessages.push(text); },
        });
      });
      const copy = await button(client, '复制').elementHandles();
      assert.equal(copy.length, 16);
      await copy[4].click();
      await copy[5].click();
      const [user, assistant] = await client.evaluate(() => window.copiedMessages);
      assert.equal(user, prompt);
      assert(assistant.includes(title + ' 第 3 轮') && assistant.includes('结束 2'),
        JSON.stringify([assistant.slice(0, 50), assistant.slice(-38)]));
      return { copied: [user.length, assistant.length] };
    }
  });
  await step('A2 · 阅读位置、两条草稿和反向选区', async () => {
    await input().fill(draft);
    await input().evaluate(el => el.setSelectionRange(1, 4, 'backward'));
    const top = await readingTop();
    await open(other);
    await input().fill('另一份草稿');
    await open(title);
    await until(async () => Math.abs(await readingTop() - top) < 3, 'restored reading position');
    assert.equal(await input().inputValue(), draft);
    const selection = await input().evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection]);
    assert.deepEqual(selection, [1, 4, 'backward']);
    return { top, restored: await readingTop(), selection };
  });
  if (preview) {
    await step('A1 · 正文快捷键查找与高亮', () => checkSearch(context, client, 'find-native', true));
    await step('A1 · 标题栏延迟恢复后查找获得焦点，关闭后快捷键返回草稿', () => checkDelayedHeader(context, client));
  }
  await step('A1 · 输入框快捷键查找与高亮', () => checkSearch(context, page, 'find-input', preview));
  await step('A1 · 分享菜单和三种完整导出', async () => {
    const sizes = await exportsForSession(context, preview);
    if (preview) await waitMounted(desktop, title);
    assert.equal(await input().inputValue(), draft);
    assert.equal(model.calls.length, 16);
    return sizes;
  });
  await verifySubmission(context, preview, title, draft);
}

module.exports = { verifyConversation };
