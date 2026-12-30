'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { button, currentTask, dropFile, waitMounted } = require('./sessions.cjs');

// A host screenshot omits native children. Verify the actual window layers
// before trusting a DOM-visible overlay or reply.
async function childCount({ app, page }) {
  return app.evaluate(({ BrowserWindow }, url) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url);
    return win.contentView.children.filter(v => v.getVisible() && v.webContents && !v.webContents.isDestroyed()
      && v.webContents.id !== win.webContents.id).length;
  }, page.url());
}

async function visibleReply(client, answer) {
  const reply = client.getByText(answer, { exact: true }).filter({ visible: true }).first();
  await reply.waitFor();
  return until(() => reply.evaluate(node => {
    let viewport = node.parentElement;
    while (viewport && (viewport.scrollHeight <= viewport.clientHeight
      || !['auto', 'scroll'].includes(getComputedStyle(viewport).overflowY))) viewport = viewport.parentElement;
    if (!viewport) return false;
    const rect = node.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    const distance = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    if (rect.height <= 0 || rect.top < Math.max(0, area.top) || rect.bottom > Math.min(innerHeight, area.bottom)
      || Math.abs(distance) > 1) return false;
    return { top: rect.top, bottom: rect.bottom, height: area.bottom, distance };
  }), 'new reply inside the visible transcript at the bottom', 5000);
}

function jumpToThirdTurn(client, preview) {
  // A remounted preview may have only the last two turns in its first page.
  return button(client, preview ? /^(?:加载并)?跳转到第 3 轮$/ : '第 3 / 8 轮').click();
}

async function verifySubmission({ desktop, profile, model, step, capture }, preview, title, draft) {
  const { page, input } = desktop;
  const before = model.calls.length;
  const client = preview ? await waitMounted(desktop, title) : page;
  const name = '本周议程.txt';
  const file = path.join(profile.cwd, name);
  fs.writeFileSync(file, '确认评审时间');
  const remove = button(page, '移除');
  const children = Number(preview);
  const third = client.getByText(title + ' 文档核对 2', { exact: true }).filter({ visible: true }).first();
  const reading = () => third.evaluate(el => el.getBoundingClientRect().top);
  const overlay = page.locator('[data-page-file-drop-overlay]');
  await step('A1 · 拖入提示、取消保留阅读位置、正文接收一份附件', async () => {
    await jumpToThirdTurn(client, preview);
    await client.mouse.move(410, 50);
    let previous;
    const top = await until(async () => {
      const y = await reading();
      const settled = previous === y;
      previous = y;
      return settled && y > 30 && y < 530 && y;
    }, 'third turn in a stable reading position', 5000);
    assert.equal(await childCount(desktop), children);
    await dropFile(page, input(), file, {
      cancel: true,
      over: async () => {
        await overlay.getByText('松开即可上传附件', { exact: true }).waitFor({ timeout: 3000 });
        await until(async () => await childCount(desktop) === 0, 'file drop prompt above native chat', 3000);
        await until(() => overlay.evaluate(el => getComputedStyle(el).opacity === '1'), 'visible drag prompt', 3000);
        const box = await overlay.boundingBox();
        assert(box.width >= 900 && box.height > 500);
        await capture(page, 'drop-cancel');
      },
    });
    await overlay.waitFor({ state: 'detached' });
    await until(async () => await childCount(desktop) === children, 'same visible transcript after Escape');
    const cancelled = await reading();
    assert(Math.abs(cancelled - top) < 3, JSON.stringify({ top, cancelled }));
    assert.equal(await input().inputValue(), draft);
    assert.equal(await remove.count(), 0);
    if (preview) {
      // An untrusted page event must not be able to stage a local file.
      await third.evaluate(el => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['ignored'], 'forged.txt'));
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      });
    }
    const dropHint = client.getByText('文件或图片拖动到此处即可添加', { exact: true });
    await dropFile(client, third, file, preview ? {
      over: async () => {
        await dropHint.waitFor({ timeout: 3000 });
        await capture(client, 'drop-transcript');
      },
    } : {});
    if (preview) await dropHint.waitFor({ state: 'detached' });
    await remove.first().waitFor({ timeout: 5000 });
    assert.equal(await remove.count(), 1);
    await overlay.waitFor({ state: 'detached' });
    await until(async () => await childCount(desktop) === children, 'live transcript after drop');
    assert.equal(await input().inputValue(), draft);
    assert.equal(model.calls.length, before);
    return { top, cancelled, attached: 1, extraCalls: model.calls.length - before };
  });
  await step('A1 · 从第三轮主动发送后可见最新回复', async () => {
    const answer = '本周评审时间已记录。';
    model.reply('', { text: answer, delay: 250 });
    await button(page, '发送消息').click();
    await until(() => model.calls.length > before && currentTask(desktop, title)?.status === 'completed', 'follow-up');
    const active = preview ? await waitMounted(desktop, title) : page;
    const viewport = await visibleReply(active, answer);
    assert.equal(await childCount(desktop), children);
    const sent = model.calls.at(-1).messages.find(m => m.role === 'user' && JSON.stringify(m).includes(draft));
    assert(sent);
    assert.equal(JSON.stringify(sent).split(name).length - 1, 1);
    assert(!JSON.stringify(sent).includes('forged.txt'));
    assert.equal(model.calls.length, before + 1);
    const rows = desktop.rows('SELECT count(*) n FROM cowork_messages WHERE session_id=? AND type=? AND content=?',
      currentTask(desktop, title).id, 'assistant', answer);
    assert.equal(rows[0].n, 1);
    await capture(active, 'follow-submission');
    const bubble = preview ? active.locator('[data-chat-flow-kind="user"]').last() : page.locator('[data-workbench-transcript]');
    const card = bubble.getByRole('button', { name: name + ' — 点击在文件夹中显示', exact: true });
    await card.waitFor({ timeout: 4500 });
    assert.equal(await card.count(), 1);
    assert.equal(await card.getByText('文本文件', { exact: true }).count(), 1);
    assert(!(await bubble.innerText()).includes(file), 'raw attachment path in the bubble');
    // Keep the product permission check and stat. Replace only the final
    // Finder call so the test never opens or inspects the user's desktop.
    await desktop.app.evaluate(({ shell }, file) => {
      globalThis.wbReveal = [];
      shell.showItemInFolder = path => { globalThis.wbReveal.push(path === file); };
    }, file);
    const reveals = () => desktop.app.evaluate(() => globalThis.wbReveal);
    if (preview) {
      await card.evaluate(async button => {
        button.click();
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      });
      assert.deepEqual(await reveals(), []);
    }
    await card.click();
    await until(async () => (await reveals()).length, 'reveal attachment through desktop shell', 4000);
    assert.deepEqual(await reveals(), [true]);
    assert.equal(model.calls.length, before + 1);
    return { viewport, calls: model.calls.length - before, replies: rows[0].n, revealed: 1 };
  });
}

module.exports = { jumpToThirdTurn, verifySubmission };
