const assert = require('node:assert/strict');
const sqlite = require('better-sqlite3');
const { until, referenceClient } = require('./desktop.cjs');
const { button, session, currentTask, waitMounted, transcript } = require('./sessions.cjs');

const title = 'WB-21 接续';
const external = 'WB 从另一端发来';
const message = 'WB 定时任务回执';
const draft = 'WB 重启前草稿';
const countMessage = (desktop, text) => desktop.rows(
  "select session_id,json_extract(metadata,'$.llmTrace.traceId') trace from cowork_messages where type='user' and content=?", text,
);

async function restartHost(desktop, sessionTitle) {
  const { page, native } = desktop;
  const client = native();
  const result = await page.evaluate(() => window.electron.dshHost.restart());
  assert(result?.ok, 'Isolated Host restart failed');
  await until(() => client.isClosed(), 'old web contents released');
  await until(async () => await page.evaluate(async () => (await window.electron.dshHost.getStatus()).phase === 'ready'),
    'host ready after restart');
  await until(async () => (await button(page, '重试').isVisible()) || transcript(page).evaluate(n => n.inert), 'recoverable view');
  if (await button(page, '重试').isVisible()) await button(page, '重试').click();
  return waitMounted(desktop, sessionTitle);
}

async function verifyRecovery({ desktop, profile, model, step, capture }, relaunch) {
  const { page, input, send, rows, native } = desktop;
  const task = () => currentTask(desktop, title);
  const complete = () => until(() => task()?.status === 'completed', 'task completed');
  const start = model.calls.length;
  await step('A3 · 计划模式、退出与执行中调整方向', async () => {
    await send(title);
    await complete();
    await waitMounted(desktop, title);
    const plan = '梳理阶段二清单';
    await send('/plan ' + plan);
    await native().getByText(/Plan mode on|计划模式已/).first().waitFor();
    await page.getByText('计划模式', { exact: true }).first().waitFor();
    await complete();
    assert.equal(countMessage(desktop, plan).length, 1);
    await send('/plan off');
    await page.getByText('计划模式', { exact: true }).first().waitFor({ state: 'hidden' });
    assert.equal(model.calls.length - start, 2);
    const running = 'WB 运行中';
    const steer = 'WB 临时补充';
    model.reply(running, { delay: 3200 });
    await send(running);
    await until(() => model.calls.length === start + 3, 'running request');
    await send(steer);
    await button(page, '调整方向').click();
    await until(() => model.calls.length === start + 4, 'steered request');
    await complete();
    assert.equal(countMessage(desktop, steer).length, 1);
    assert.equal(countMessage(desktop, steer)[0].session_id, task().id);
    assert(JSON.stringify(model.calls.at(-1).messages.at(-1)).includes(steer));
    assert.equal(model.calls.length - start, 4);
    await capture(native(), 'steer');
  });

  await step('A4 / A7 · 另一 DSH 客户端发起，本机跟随同一会话', async () => {
    const taskBefore = task();
    await input().fill(draft);
    const before = model.calls.length;
    const peer = await referenceClient(desktop, title);
    try {
      const remoteInput = peer.client.getByRole('textbox', { name: /发消息/ });
      model.reply(external, { text: '跨客户端同步结束', delay: 1200 });
      await remoteInput.fill(external);
      await remoteInput.press('Enter');
      await until(() => countMessage(desktop, external).length > 0, 'external user message');
      await native().getByText('跨客户端同步结束').first().waitFor();
      await until(() => rows('select id from cowork_messages where session_id=? and content=?',
        taskBefore.id, '跨客户端同步结束').length === 1, 'external assistant message');
      await complete();
      assert.deepEqual(task(), taskBefore);
      const [result] = countMessage(desktop, external);
      assert.equal(countMessage(desktop, external).length, 1);
      assert.equal(result.session_id, taskBefore.id);
      assert(result.trace);
      assert.equal(await input().inputValue(), draft);
      assert.equal(model.calls.length - before, 1);
      await capture(native(), 'second-client');
      return { calls: 1, traces: 1, messages: 1 };
    } finally {
      await peer.close();
    }
  });

  await step('A7 · 定时任务立即执行、本地回执和独立历史', async () => {
    const before = model.calls.length;
    const id = await page.evaluate(async ({ cwd, message }) => {
      const result = await window.electron.scheduledTasks.create({
        name: 'WB 手动触发', description: '同一隔离项目', enabled: false,
        schedule: { kind: 'at', at: '2099-01-01T00:00:00.000Z' },
        sessionTarget: 'isolated', wakeMode: 'now', agentId: 'main',
        payload: { kind: 'agentTurn', message, workingDirectory: cwd }, delivery: { mode: 'none' },
      });
      await window.electron.scheduledTasks.runManually(result.task.id);
      return result.task.id;
    }, { cwd: profile.cwd, message });
    const run = await until(async () => {
      const [result] = await page.evaluate(async id => (await window.electron.scheduledTasks.listRuns(id)).runs, id);
      return result?.status === 'success' && result;
    }, 'scheduled run');
    assert.match(run.summary, /工作台测试完成/);
    assert.notEqual(run.sessionId, task().id);
    const [scheduled] = rows('select * from cowork_sessions where id=?', run.sessionId);
    assert.equal(scheduled.agent_id, 'main');
    assert.equal(scheduled.cwd, profile.cwd);
    assert.equal(scheduled.status, 'completed');
    assert.equal(model.calls.length - before, 1);
    assert.equal(await input().inputValue(), draft);
    assert.equal(rows('select count(*) n from cowork_messages where session_id=? and content=?', run.sessionId, message)[0].n, 1);
    return { calls: 1, status: run.status };
  });

  await step('A3 / A8 · Host 重启，回到原会话并保留草稿', async () => {
    const prior = task();
    const before = model.calls.length;
    const restored = await restartHost(desktop, title);
    await restored.getByText('跨客户端同步结束').first().waitFor();
    assert.deepEqual(task(), prior);
    assert.equal(await input().inputValue(), draft);
    assert.equal(model.calls.length - before, 0);
    assert.equal(countMessage(desktop, external).length, 1);
    await capture(restored, 'restored');
  });

  await step('A4 / A7 · 回复已入库但进度未保存，冷启动后复用原消息', async () => {
    const id = task().id;
    const reply = () => desktop.rows(`SELECT id, json_extract(metadata, '$.seq') seq,
        json_extract(metadata, '$.dshSessionId') nativeId
      FROM cowork_messages WHERE session_id=? AND type='assistant' AND content=?`, id, '跨客户端同步结束');
    const [original] = reply();
    assert(original?.nativeId && Number.isInteger(original.seq) && original.seq > 0);
    const prompt = countMessage(desktop, external);
    const before = model.calls.length;
    desktop = await relaunch(p => {
      // Only rewind the disposable profile's local watermark while Electron is closed.
      const db = sqlite(p.dbPath, { fileMustExist: true });
      try {
        const result = db.prepare(`UPDATE local_dsh_session_bindings SET synced_seq=?
          WHERE cowork_session_id=? AND dsh_session_id=? AND synced_seq>=?`)
          .run(original.seq - 1, id, original.nativeId, original.seq);
        assert.equal(result.changes, 1);
      } finally {
        db.close();
      }
    });
    await until(() => desktop.rows('SELECT synced_seq FROM local_dsh_session_bindings WHERE cowork_session_id=?',
      id)[0]?.synced_seq > original.seq, 'external journal replay');
    assert.deepEqual(reply(), [original]);
    assert.deepEqual(countMessage(desktop, external), prompt);
    assert.equal(model.calls.length, before);
    return { calls: 0, messages: 1, traces: 1, preservedId: true };
  });

  await step('A7 · 删除历史后清理绑定', async () => {
    const target = task();
    const before = model.calls.length;
    const deleted = await desktop.page.evaluate(id => window.electron.cowork.deleteSession(id), target.id);
    assert.notEqual(deleted?.success, false);
    await until(() => !task(), 'removed session');
    assert.equal(desktop.rows('select * from local_dsh_session_bindings where cowork_session_id=?', target.id).length, 0);
    assert.equal(model.calls.length, before);
  });
}

async function verifyHistory({ desktop, model, step }) {
  await step('A7 · 冷启动不复活已删除历史，定时任务仍可查看', async () => {
    const { rows, page } = desktop;
    const before = model.calls.length;
    await page.getByRole('tree').getByText(message, { exact: true }).first().click();
    const scheduled = currentTask(desktop, message);
    assert(scheduled);
    await until(async () => await page.evaluate(async () => (await window.electron.dshHost.getStatus()).phase === 'ready'), 'host startup');
    await until(async () => (await page.getByText('工作台测试完成').first().isVisible())
      || await desktop.native()?.getByText('工作台测试完成').first().isVisible(), 'scheduled history');
    assert.equal(rows('select id from cowork_sessions where title like ?', title + '%').length, 0);
    assert.equal(await session(page, title).count(), 0);
    assert.equal(countMessage(desktop, external).length, 0);
    assert.equal(countMessage(desktop, message).length, 1);
    assert.equal(model.calls.length, before);
  });
}

module.exports = { verifyRecovery, verifyHistory, restartHost };
