const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./desktop.cjs');
const {
  DeliveryMode, PayloadKind, RunDeliveryStatus, ScheduleKind, SessionTarget, TaskStatus, WakeMode,
} = require('../../dist-electron/scheduledTask/constants.js');
const {
  DshScheduleTool, ScheduleEditAction, ScheduleToolError,
} = require('../../dist-electron/shared/dshEngine/hostConstants.js');

// Exercise the original desktop task and its run conversation, including persistence
// across a cold start. Only the loopback model handles manual and timed turns.
async function verifySchedule({ desktop, profile, model, step }, relaunch) {
  const cwd = path.join(profile.cwd, 'nightly');
  fs.mkdirSync(cwd);
  const original = 'WB 原指令';
  const schedule = { kind: ScheduleKind.Cron, expr: '20 18 * * *', tz: 'Asia/Shanghai' };
  let id;
  let sessionId;
  let other;
  const contextMarker = '## Scheduled Task Follow-up';
  const requestText = index => JSON.stringify(model.calls[index].messages);
  const get = async (taskId = id) => {
    const result = await desktop.page.evaluate(id => window.electron.scheduledTasks.get(id), taskId);
    assert(result.success && result.task, result.error);
    return result.task;
  };
  const waitForRun = async (taskId, count, prompt, summary) => {
    const run = await until(async () => {
      const { runs } = await desktop.page.evaluate(id => window.electron.scheduledTasks.listRuns(id), taskId);
      return runs.length === count && runs[0].status !== TaskStatus.Running && runs[0];
    }, 'scheduled task run ' + count);
    assert.equal(run.status, TaskStatus.Success, run.error);
    assert.equal(run.deliveryStatus, RunDeliveryStatus.NotRequested);
    assert.equal(run.summary, summary);
    assert.deepEqual(desktop.rows("SELECT content FROM cowork_messages WHERE session_id=? AND type='user' " +
      "AND json_extract(metadata,'$.requestId')=?", run.sessionId, run.id), [{ content: prompt }]);
    return run;
  };
  const trigger = async (count, prompt, summary) => {
    const start = model.calls.length;
    model.reply(call => JSON.stringify(call.messages).includes(prompt), { text: summary });
    const result = await desktop.page.evaluate(id => window.electron.scheduledTasks.runManually(id), id);
    assert(result.success, result.error);
    const run = await waitForRun(id, count, prompt, summary);
    assert.equal(model.calls.length, start + 1);
    assert(!requestText(start).includes(contextMarker));
    return run.sessionId;
  };

  await step('普通对话首轮和追问均不带定时任务提示且仅暴露 schedule_* 工具', async () => {
    for (const text of ['WB 普通会话', '以后都用内置浏览器']) {
      const start = model.calls.length;
      const reply = '普通消息已收到 ' + start;
      model.reply(call => JSON.stringify(call.messages).includes(text), { text: reply });
      await desktop.send(text);
      await desktop.page.getByText(reply, { exact: true }).first().waitFor();
      assert.equal(model.calls.length, start + 1);
      assert(!requestText(start).includes(contextMarker));
      const toolNames = model.calls[start].tools.map(t => t.name);
      for (const name of Object.values(DshScheduleTool)) assert(toolNames.includes(name), name + ' not registered');
      assert(!toolNames.includes('lobster_schedule'), 'legacy lobster_schedule should not be registered');
    }
  });

  await step('创建暂停的桌面 Cron，执行原指令并打开历史会话', async () => {
    const task = {
      name: 'WB 晚间汇总', description: '仅本地测试', enabled: false, schedule,
      sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now, agentId: 'main',
      payload: { kind: PayloadKind.AgentTurn, message: original, workingDirectory: cwd, timeoutSeconds: 120 },
      delivery: { mode: DeliveryMode.None },
    };
    const created = await desktop.page.evaluate(task => window.electron.scheduledTasks.create(task), task);
    assert(created.success, created.error);
    id = created.task.id;
    const summary = '已执行原指令';
    sessionId = await trigger(1, original, summary);
    const duplicate = await desktop.page.evaluate(task => window.electron.scheduledTasks.create(task), {
      ...task, payload: { ...task.payload, message: 'WB 同名任务，保留原样' },
    });
    assert(duplicate.success, duplicate.error);
    other = duplicate.task;
    desktop = await relaunch();
    const [session] = desktop.rows(
      'SELECT title, cwd, scheduled_task_id, system_prompt FROM cowork_sessions WHERE id=?',
      sessionId,
    );
    assert.equal(session.scheduled_task_id, id);
    assert.equal(session.cwd, cwd);
    assert(session.system_prompt.includes('# 回复风格'), 'scheduled session should persist normalized systemPrompt');
    await desktop.page.getByRole('tree').getByText(session.title, { exact: true }).first().click();
    await desktop.page.getByText(summary, { exact: true }).first().waitFor();
  });

  const tool = async (request, name, args) => {
    const start = model.calls.length;
    model.reply(call => JSON.stringify(call.messages).includes(request), { tool: name, args });
    await desktop.send(request);
    await until(() => model.calls.length >= start + 2
      && desktop.rows('SELECT status FROM cowork_sessions WHERE id=?', sessionId)[0].status === 'completed', name);
    assert.equal(model.calls.length, start + 2);
    assert(requestText(start).includes(contextMarker));
    assert(requestText(start).includes(id));
    const [user] = desktop.rows("SELECT content FROM cowork_messages WHERE session_id=? AND type='user' " +
      'ORDER BY sequence DESC LIMIT 1', sessionId);
    assert.equal(user.content, request);
    const definition = model.calls[start].tools.find(tool => tool.name === name);
    assert(definition, name + ' not registered');
    assert(!model.calls[start].tools.some(t => t.name === 'lobster_schedule'));
    if (name === DshScheduleTool.Edit) {
      const fields = definition.parameters.properties;
      assert(fields.action.enum.includes(ScheduleEditAction.UpdatePrompt));
      assert(fields.expectedUpdatedAt && fields.scheduleKind && fields.deliveryTarget && fields.popoGroup);
      assert(!fields.rrule && !fields.target);
    }
    const [last] = desktop.rows("SELECT content,metadata FROM cowork_messages WHERE session_id=? AND type='tool_result' " +
      'ORDER BY sequence DESC LIMIT 1', sessionId);
    assert(last && !JSON.parse(last.metadata).isError, last?.content.slice(0, 150));
    return last.content;
  };
  const view = async current => {
    const result = JSON.parse(await tool('查看这条定时任务的完整指令', DshScheduleTool.View, { id }));
    assert.equal(result.id, id);
    assert.equal(result.title, current.name);
    assert.equal(result.prompt, current.payload.message);
    assert.equal(result.updatedAt, current.updatedAt);
    assert.equal(result.active, false);
    return result;
  };
  const checkEdit = async (before, prompt) => {
    const after = await get();
    assert.notEqual(after.updatedAt, before.updatedAt);
    assert.deepEqual(after, {
      ...before, updatedAt: after.updatedAt, payload: { ...before.payload, message: prompt },
    });
    return view(after);
  };

  await step('从同名任务中定位当前会话对应的任务，列表只返回摘要，详情包含完整指令', async () => {
    const result = JSON.parse(await tool('查找暂停的晚间汇总', DshScheduleTool.List, {
      active: false, limit: 1, offset: 0,
    }));
    assert.equal(result.total, 2);
    assert.equal(result.currentTaskId, id);
    assert.notEqual(result.currentTaskId, other.id);
    id = result.currentTaskId;
    assert(!Object.hasOwn(result.items[0], 'prompt'));
    await view(await get());
  });

  await step('在运行会话中只改指令，回读并拒绝过期版本覆盖', async () => {
    const before = await get();
    const prompt = 'WB 先检查本地样例，再汇总';
    const updated = JSON.parse(await tool('把执行指令改为先检查样例', DshScheduleTool.Edit, {
      id, action: ScheduleEditAction.Update, prompt, expectedUpdatedAt: before.updatedAt,
    }));
    assert.deepEqual(updated, await checkEdit(before, prompt));
    const saved = await get();
    const conflict = JSON.parse(await tool('模拟从旧页面提交过期版本', DshScheduleTool.Edit, {
      id, action: ScheduleEditAction.Update, prompt: original, expectedUpdatedAt: before.updatedAt,
    }));
    assert.equal(conflict.code, ScheduleToolError.Conflict);
    assert.deepEqual(await get(), saved);
  });

  await step('schedule_edit 兼容桌面投递与空 POPO / 定时占位参数', async () => {
    const before = await get();
    const prompt = 'WB 统一接口更新指令与定时兼容';
    await tool('用统一编辑接口修改这条定时任务', DshScheduleTool.Edit, {
      id, action: ScheduleEditAction.Update, prompt, expectedUpdatedAt: before.updatedAt,
      deliveryTarget: 'desktop', popoGroup: '', popoAtUids: [],
      scheduleKind: schedule.kind, cronExpr: schedule.expr, tz: schedule.tz, everyMinutes: 1, at: '',
    });
    await checkEdit(before, prompt);
  });

  const final = 'WB 使用内置浏览器检查登录状态后处理本地样例';
  await step('仅改指令时忽略模型补齐的名称、启用状态及投递字段', async () => {
    const before = await get();
    const updated = JSON.parse(await tool('以后都用内置浏览器', DshScheduleTool.Edit, {
      id, action: ScheduleEditAction.UpdatePrompt, prompt: final,
      expectedUpdatedAt: before.updatedAt, title: '勿改名', active: true,
      scheduleKind: ScheduleKind.Cron, cronExpr: '0 7 * * *', deliveryTarget: 'desktop',
    }));
    assert.deepEqual(updated, await checkEdit(before, final));
  });

  await step('再次手动执行，同一会话只收到一次新指令且无外部投递', async () => {
    assert.equal(await trigger(2, final, '已执行新指令'), sessionId);
    assert.equal((await get()).enabled, false);
    assert.deepEqual(await get(other.id), other);
    assert.equal(desktop.rows('SELECT id FROM lobster_scheduled_tasks').length, 2);
    return { tasks: 2, runs: 2, deliveries: 0 };
  });

  await step('对话创建一次性任务并修改指令，等待真实到点触发', async () => {
    const due = Date.now() + 16_000;
    const created = JSON.parse(await tool('创建一次性本地提醒', DshScheduleTool.Create, {
      title: 'WB 一次性任务', prompt: 'WB 待替换的提醒', scheduleKind: ScheduleKind.At, at: new Date(due).toISOString(),
    }));
    assert(created.id && created.id !== id);
    const prompt = 'WB 按时执行新提醒';
    await tool('仅修改一次性提醒的指令', DshScheduleTool.Edit, {
      id: created.id, action: ScheduleEditAction.UpdatePrompt, prompt, expectedUpdatedAt: created.updatedAt,
    });
    const pending = await get(created.id);
    assert.equal(pending.delivery.mode, DeliveryMode.None);
    assert.equal(pending.payload.message, prompt);
    assert.equal(pending.state.nextRunAtMs, due);

    const start = model.calls.length;
    const summary = '新提醒已按时完成';
    model.reply(call => JSON.stringify(call.messages).includes(prompt), { text: summary });
    // Wait on the real scheduler's next poll, without a manual run or clock override.
    await delay(Math.max(0, due - Date.now()));
    const run = await waitForRun(created.id, 1, prompt, summary);
    const finished = await get(created.id);
    assert(Date.parse(run.startedAt) >= due);
    assert.notEqual(run.sessionId, sessionId);
    assert.equal(finished.enabled, false);
    assert.equal(finished.state.nextRunAtMs, null);
    assert.equal(model.calls.length, start + 1);
    assert(!requestText(start).includes(contextMarker));

    // Completed/expired one-shot task accepts non-timing edits with empty timing placeholders.
    const revised = JSON.parse(await tool('修改已结束一次性任务的文案并附带空时间占位', DshScheduleTool.Edit, {
      id: created.id, action: ScheduleEditAction.Update, prompt: 'WB 过期任务已修订文案',
      expectedUpdatedAt: finished.updatedAt, cronExpr: '', tz: '', at: '', popoGroup: '', popoAtUids: [],
    }));
    assert.equal(revised.prompt, 'WB 过期任务已修订文案');
    assert.equal(revised.active, false);

    return { runs: 1, delivery: run.deliveryStatus, delayMs: Date.parse(run.startedAt) - due };
  });

  await step('删除关联任务后在原历史会话追问不再注入定时任务提示', async () => {
    const deleted = await desktop.page.evaluate(
      taskId => window.electron.scheduledTasks.delete(taskId, { deleteSessions: false }),
      id,
    );
    assert(deleted.success, deleted.error);
    const prevCount = model.calls[model.calls.length - 1].messages.length;
    const start = model.calls.length;
    const reply = '任务删除后普通回复';
    model.reply(call => JSON.stringify(call.messages).includes('任务已删除后的追问'), { text: reply });
    await desktop.send('任务已删除后的追问');
    await desktop.page.getByText(reply, { exact: true }).first().waitFor();
    assert.equal(model.calls.length, start + 1);
    const newTurnText = JSON.stringify(model.calls[start].messages.slice(prevCount));
    assert(!newTurnText.includes(contextMarker), 'deleted task follow-up must not inject Scheduled Task Follow-up');
  });
}

module.exports = { verifySchedule };
