'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');

const title = '核对五项任务进度';
const reminder = 'An open task list has remained unchanged';
const interval = 64; // dsh-tool-todo default, measured in assistant messages since the write.
const status = { active: 'in_progress', pending: 'pending', done: 'completed' };
const open = [status.active, ...Array(4).fill(status.pending)];
const partial = [status.done, status.active, status.pending];
const paused = [status.done, status.pending, status.pending];
const panel = client => client.getByTestId('todo-panel');

async function checkPanel(client, expected) {
  const dock = panel(client);
  await dock.waitFor();
  const header = dock.getByRole('button');
  if (await header.getAttribute('aria-expanded') === 'false') await header.click();
  const items = dock.locator('li[data-status]');
  await until(async () => {
    const states = await items.evaluateAll(rows => rows.map(row => row.dataset.status));
    return states.length === expected.length && states.every((s, i) => s === expected[i]);
  }, 'todo panel ' + expected.join(','));
  const label = await header.innerText();
  assert.equal(label.includes('进行中'), expected.includes(status.active));
  return label;
}

async function verifyTodos({ desktop, profile, model, step, capture }, relaunch) {
  const task = () => currentTask(desktop, title);
  const reply = options => model.reply(() => true, options);
  const write = states => reply({
    tool: 'todo_write',
    args: { todos: states.map((value, i) => ({ content: '核对文件 ' + (i + 1), status: value })) },
  });
  // Different files avoid the repeated-tool guard without a timer or a live provider.
  const reads = () => {
    for (let i = 0; i < interval; i++) {
      const file = path.join(profile.cwd, 'sample-' + i + '.txt');
      fs.writeFileSync(file, String(i));
      reply({ tool: 'read', args: { file_path: file } });
    }
  };
  const finish = async text => {
    await until(() => task()?.status === 'completed', 'completed turn', 60_000);
    await desktop.native().getByText(text, { exact: true }).first().waitFor();
  };
  const restart = async () => {
    desktop = await relaunch(null, { reuseWorkingDirectory: true });
    await session(desktop.page, title).first().click();
    return waitMounted(desktop, title);
  };

  const delivered = '已交付全部五个文件。';
  await step('仅写一次清单，运行时显示一项进行中和四项待处理，正常结束后隐藏', async () => {
    const gate = Promise.withResolvers();
    write(open);
    reply({ text: delivered, split: 0, resume: gate.promise });
    let client;
    try {
      await desktop.send(title);
      client = await waitMounted(desktop, title);
      assert.match(await checkPanel(client, open), /1 进行中\s*·\s*4 待处理/);
      await capture(client, 'todos-running');
    } finally {
      gate.resolve();
    }
    await finish(delivered);
    await panel(client).waitFor({ state: 'detached' });
    assert.equal(model.calls.length, 2);
    await capture(client, 'todos-finished');
  });

  await step('重启重开后不显示旧进度，新一轮长任务不会收到上轮提醒', async () => {
    const client = await restart();
    await client.getByText(delivered, { exact: true }).first().waitFor();
    assert.equal(await panel(client).count(), 0);
    const start = model.calls.length;
    reads();
    const text = '第二轮核对结束。';
    reply({ text });
    await desktop.send('再核对一批文件');
    await until(() => model.calls.length >= start + interval + 1, 'read batch', 60_000);
    await finish(text);
    assert(!model.calls.slice(start).some(call => JSON.stringify(call.messages).includes(reminder)));
    assert.equal(await panel(client).count(), 0);
  });

  await step('长任务收到原生提醒，更新为全部完成后保留清单', async () => {
    const start = model.calls.length;
    write(partial);
    reads();
    const done = partial.map(() => status.done);
    write(done);
    const text = '三个步骤都已勾选。';
    reply({ text });
    await desktop.send('按清单完成三项检查');
    await until(() => model.calls.length >= start + interval + 3, 'reminder and completion', 60_000);
    await finish(text);
    const requests = model.calls.slice(start);
    const first = requests.findIndex(call => JSON.stringify(call.messages).includes(reminder));
    assert.equal(first, interval + 1);
    const client = desktop.native();
    assert.match(await checkPanel(client, done), /3 已完成/);
    assert.equal(await client.getByText(reminder, { exact: false }).count(), 0);
    assert.equal(desktop.rows("SELECT id FROM cowork_messages WHERE session_id=? AND type='user'", task().id).length, 3);
    await capture(client, 'todos-completed');
    return { stepsBeforeReminder: first - 1 };
  });

  await step('点击停止，保留已完成项，进行中变为待处理', async () => {
    const gate = Promise.withResolvers();
    const start = model.calls.length;
    write(partial);
    reply({ text: '还有两项', resume: gate.promise });
    try {
      await desktop.send('检查到一半时停止');
      await until(() => model.calls.length === start + 2, 'active response');
      await checkPanel(desktop.native(), partial);
      await button(desktop.page, '停止').click();
      await until(() => task()?.status !== 'running', 'stopped');
      await checkPanel(desktop.native(), paused);
      await capture(desktop.native(), 'todos-stopped');
    } finally {
      gate.resolve();
    }
  });

  await step('模型出错后清单不再转圈，重启重开仍保留待处理项', async () => {
    write(partial);
    reply({ error: 400 });
    await desktop.send('模拟检查中断');
    await until(() => task()?.status === 'error', 'provider failure');
    await checkPanel(desktop.native(), paused);
    const client = await restart();
    await checkPanel(client, paused);
    await capture(client, 'todos-error-history');
  });
}

module.exports = { verifyTodos };
