const assert = require('node:assert/strict');
const { plan, users } = require('./accounts.cjs');
const { modelId } = require('./model.cjs');
const { digest, Lane, Outcome, reconcile } = require('./ledger.cjs');
const { until } = require('./desktop.cjs');
const { currentTask, waitMounted } = require('./sessions.cjs');
const { title, nativePrompt } = require('./business.cjs');

const levels = { off: '关闭', low: '低', high: '高', max: '最大' };

async function choose({ page, rows }, lane, level) {
  const isPlan = lane === Lane.Plan;
  const model = isPlan ? plan.modelId : modelId;
  const name = isPlan ? plan.modelName : 'Workbench Local';
  const group = isPlan ? '套餐模型' : '自定义模型';
  const trigger = page.locator('button[aria-expanded=false]').filter({ hasText: /Workbench (Local|Plan)/ });
  await trigger.first().click();
  await page.getByRole('tab', { name: group, exact: true }).click();
  const option = page.locator('button[aria-haspopup=menu]').filter({ hasText: name });
  await option.first().focus();
  await page.getByRole('button', { name: /思考强度/ }).focus();
  if (level === 'off') await page.getByRole('switch', { name: '思考模式', checked: true }).click();
  else await page.getByRole('menuitemradio', { name: levels[level], exact: true }).click();
  await until(() => {
    const [agent] = rows("SELECT model,thinking_level FROM agents WHERE id='main'");
    return agent?.model?.endsWith('/' + model) && agent.thinking_level === level;
  }, 'agent model and level ' + model + '/' + level);
  await page.locator('button[aria-expanded=true]').filter({ hasText: /Workbench (Local|Plan)/ }).first().click();
  await trigger.filter({ hasText: name }).first().waitFor();
}

async function verifyChoices({ desktop, model, step, capture }, lane) {
  const { page, send } = desktop;
  const cases = lane === Lane.Plan ? ['off', 'max'] : ['low'];
  for (const level of cases) {
    const subject = 'WB ' + lane + ' ' + level;
    await step('A4 · ' + subject + ' 模型选择和思考强度', async () => {
      const before = model.calls.length;
      await choose(desktop, lane, level);
      await send(subject);
      await until(() => currentTask(desktop, subject)?.status === 'completed', 'model response');
      const client = await waitMounted(desktop, subject);
      await client.getByText('工作台测试完成').first().waitFor();
      assert.equal(model.calls.length, before + 1);
      const item = model.ledger.entries[before];
      assert.equal(item.lane, lane);
      assert.equal(item.model, lane === Lane.Plan ? plan.modelId : modelId);
      assert.equal(lane === Lane.Plan ? item.options : item.effort, level);
      await capture(client, 'selection-' + level);
      await page.getByRole('button', { name: /新建任务/ }).first().click();
      return { model: item.model, lane, level };
    });
  }
  await choose(desktop, lane, 'high');
  return cases;
}

function scenario(rows, lane, choices) {
  const userRows = (filter, ...values) => rows(
    "SELECT m.session_id,m.content,m.metadata,m.id FROM cowork_messages m JOIN cowork_sessions s ON s.id=m.session_id " +
    "WHERE m.type='user' AND " + filter + " ORDER BY m.rowid", ...values);
  const main = userRows('s.title=?', title);
  const fork = userRows('s.parent_session_id=? AND m.content=?', main[0].session_id, 'WB 分支私有消息');
  const side = rows("SELECT side_chat_id session_id,content,metadata,id FROM cowork_side_chat_messages WHERE type='user'");
  assert.deepEqual(main.map(r => r.content), [
    title, 'WB-排队一', 'WB-排队二', 'WB-子任务', 'WB-失败用例', 'WB-失败用例', 'WB-用户停止', nativePrompt,
  ]);
  assert.equal(fork.length, 1);
  assert.deepEqual(side.map(r => r.content), ['核对旁路']);
  const expected = [];
  const seen = new Set();
  const turns = [];
  const add = (message, count = 1, outcome = Outcome.Completed, level = 'high') => {
    const meta = JSON.parse(message.metadata);
    const trace = digest(meta.llmTrace?.traceId);
    assert(trace && !seen.has(trace), 'unique persisted user turn');
    seen.add(trace);
    const isPlan = lane === Lane.Plan;
    const charged = isPlan && outcome === Outcome.Completed ? count : 0;
    turns.push({ trace, charged, usage: meta.turnUsage });
    for (let i = 0; i < count; i++) {
      expected.push({
        trace, lane, outcome, session: digest(message.session_id), user: digest(encodeURIComponent(message.content)),
        ...(isPlan ? { account: 'A', model: plan.modelId, options: level, effort: level === 'off' ? undefined : level } : { model: modelId, effort: level }),
      });
    }
  };
  for (const level of choices) {
    const messages = userRows('s.title=?', 'WB ' + lane + ' ' + level);
    assert.equal(messages.length, 1);
    add(messages[0], 1, Outcome.Completed, level);
  }
  add(main[0]);
  add(main[1]);
  add(main[2]);
  add(side[0]);
  add(main[3], 4);
  add(main[4], 1, Outcome.Rejected);
  add(main[5]);
  add(main[6], 1, Outcome.Cancelled);
  add(main[7]);
  add(fork[0]);
  const owners = rows('SELECT DISTINCT owner_user_id,owner_scope_key FROM cowork_session_ownership');
  assert.deepEqual(owners, [{ owner_user_id: String(users.A.userId), owner_scope_key: 'personal' }]);
  return { expected, turns };
}

async function verifyLedger({ desktop, model, step }, lane, choices) {
  const { rows, page } = desktop;
  await step('A4 · 对照回环请求、用户轮次、用量回写和额度', async () => {
    const { entries, queries } = model.ledger;
    await until(() => entries.length && entries.every(item => item.outcome), 'all request outcomes');
    const { expected } = scenario(rows, lane, choices);
    const quota = await page.evaluate(async () => (await window.electron.auth.getQuota()).quota);
    const totals = reconcile(expected, entries, quota.creditsUsed);
    assert.equal(quota.creditsRemaining, 900 - totals.credits);
    const turns = await until(() => {
      const { turns } = scenario(rows, lane, choices);
      return turns.every(t => !t.charged || t.usage?.status === 'settled') && turns;
    }, 'all billed turns persisted');
    for (const turn of turns) {
      const { usage, trace, charged } = turn;
      if (!charged) {
        assert.equal(usage?.creditsUsed || 0, 0);
        continue;
      }
      assert(queries.has(trace));
      assert.equal(digest(usage.traceId), trace);
      assert.equal(usage.requestCount, charged);
      assert.equal(usage.creditsUsed, charged * 2);
      assert.equal(usage.totalTokens, charged * 108);
      assert.deepEqual(usage.models, [plan.modelId]);
    }
    return { fixture: 'loopback', lane, ...totals, turns: turns.length, entries,
      settled: turns.filter(t => t.charged > 0).length };
  });
}

module.exports = { verifyChoices, verifyLedger, choose };
