const assert = require('node:assert/strict');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');

async function verifyCompanion({ desktop, model, step, capture }) {
  const { input, page, pages, rows, send } = desktop;
  const main = 'WB 主窗口任务';
  const title = 'WB 伴侣提问';
  const followUp = 'WB 伴侣追问';
  const answer = '来自伴侣追问的答复';
  const draft = '主窗口待补充的草稿';
  const completed = title => currentTask(desktop, title)?.status === 'completed';
  const messages = id => rows("select content from cowork_messages where type='user' and session_id=? order by created_at", id)
    .map(row => row.content);
  await step('A7 · 桌面伴侣从面板发起独立任务，在结果卡中追问', async () => {
    await send(main);
    await until(() => completed(main), 'main task');
    await waitMounted(desktop, main);
    await input().fill(draft);
    await page.evaluate(() => window.electron.desktopCompanion.togglePanel());
    const panel = await until(() => pages().find(p => p.url().includes('/companion-composer.html')), 'companion composer');
    // The textbox can accept fill() before panelReady shows the native window.
    // Windows drops pointer events during that first resize. Wait for the
    // composer to finish entering, ignoring animations elsewhere in the panel.
    await panel.waitForFunction(() => {
      const input = document.querySelector('textarea:enabled');
      return document.visibilityState === 'visible' && document.hasFocus()
        && input?.checkVisibility({ opacityProperty: true })
        && !document.getAnimations().some(({ effect }) => effect?.target?.contains(input));
    });
    await panel.getByRole('textbox').fill(title);
    await button(panel, '发送消息').click();
    await until(() => completed(title), 'companion task');
    const result = await until(async () => {
      for (const p of pages().filter(p => p.url().includes('/desktop-companion.html'))) {
        if (await p.getByRole('button', { name: /追问.*WB 伴侣提问/ }).isVisible()) return p;
      }
    }, 'companion result');
    result.setDefaultTimeout(8000);
    const card = result.getByRole('button', { name: /WB 伴侣提问.*已完成/ });
    await card.waitFor();
    // The notification is initially non-focusable. Activate the companion's
    // recent tasks surface before sending keyboard events to its controls.
    await result.evaluate(() => window.electron.desktopCompanion.openResult());
    await result.evaluate(() => window.electron.desktopCompanion.pinResult(true));
    // Electron can drop pointerdown during the initial native window resize.
    // Wait for the compact card and its shadow margins to fit the viewport.
    await result.waitForFunction(() => {
      const stack = document.querySelector('.result-stack')?.getBoundingClientRect();
      return document.hasFocus() && stack && Math.abs(stack.bottom + stack.top - innerHeight) <= 1;
    });
    const follow = result.getByRole('button', { name: /追问.*WB 伴侣提问/ });
    await card.hover();
    await result.waitForFunction(() => {
      const actions = document.querySelector('.result-task-actions');
      return actions && getComputedStyle(actions).opacity === '1';
    });
    await follow.click();
    await result.getByRole('button', { name: /追问.*WB 伴侣提问/, expanded: true }).waitFor();
    const prompt = result.getByRole('textbox');
    await result.waitForFunction(() => document.hasFocus() && document.activeElement?.matches('input'));
    model.reply(followUp, { text: answer });
    await result.keyboard.insertText(followUp);
    assert.equal(await prompt.inputValue(), followUp);
    await result.keyboard.press('Enter');
    await until(() => model.calls.length >= 3 && completed(title), 'follow-up');
    const task = currentTask(desktop, title);
    assert.notEqual(task.id, currentTask(desktop, main).id);
    assert.deepEqual(messages(task.id), [title, followUp]);
    assert.deepEqual(messages(currentTask(desktop, main).id), [main]);
    assert.equal(await input().inputValue(), draft);
    await result.getByText(answer).first().waitFor();
    await capture(result, 'companion-result');
    await result.getByRole('button', { name: /WB 伴侣提问.*在主窗口打开/ }).press('Enter');
    return { tasks: 2, calls: model.calls.length };
  });
  await step('A7 · 从结果卡打开同一条 DSH 历史，切回原任务恢复草稿', async () => {
    const client = await waitMounted(desktop, title);
    await client.getByText(answer, { exact: true }).first().waitFor();
    const text = await client.locator('body').innerText();
    assert(text.indexOf(title) < text.indexOf(followUp) && text.indexOf(followUp) < text.indexOf(answer));
    assert.equal(await input().inputValue(), '');
    await capture(client, 'companion-handoff');
    await session(page, main).click();
    await waitMounted(desktop, main);
    assert.equal(await input().inputValue(), draft);
    assert.equal(model.calls.length, 3);
    assert.deepEqual(messages(currentTask(desktop, title).id), [title, followUp]);
  });
}

module.exports = { verifyCompanion };
