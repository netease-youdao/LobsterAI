const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const sqlite = require('better-sqlite3');
const { until } = require('./desktop.cjs');
const { button, compose, currentTask, session, transcript, waitMounted } = require('./sessions.cjs');
const { summary, scrollFrames } = require('./performance.cjs');

const titles = ['WB-日报整理', 'WB-午间排期', 'WB-讨论纪要'];
const drafts = ['明天跟进进度', '安排下午的评审', '周五前确认结论'];
const marker = '冬季例会归档';
const oldReply = '归档记录已核对';
const answer = index => '已核对第' + (index + 1) + '项议程';

// Only numeric aggregates leave SQLite. The isolated Electron process and its
// Host receive generated data, and never need a path to the source database.
function historyShape() {
  const source = process.env.WORKBENCH_HISTORY;
  if (!source) return { sessions: 1600, titleLength: 24, length: 420, paragraphs: 6 };
  assert(path.isAbsolute(source));
  const db = sqlite(source, { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    const shape = db.prepare(
      "SELECT count(*) sessions, round(avg(length(title))) titleLength FROM cowork_sessions " +
      "WHERE agent_id='main' AND status='completed' AND nullif(scheduled_task_id,'') IS NULL " +
      "AND nullif(parent_session_id,'') IS NULL",
    ).get();
    const messages = db.prepare(
      "SELECT round(avg(length(content))) length, " +
      "round(avg(1 + length(content) - length(replace(content,char(10),'')))) paragraphs " +
      "FROM (SELECT content FROM cowork_messages WHERE type='assistant' AND length(content)>0 ORDER BY rowid DESC LIMIT 1000)",
    ).get();
    assert(shape.sessions > 0 && messages.length > 0);
    return {
      sessions: Math.min(10000, shape.sessions), titleLength: Math.min(80, shape.titleLength),
      length: Math.min(2500, messages.length), paragraphs: Math.min(30, messages.paragraphs),
    };
  } finally {
    db.close();
  }
}

function seedHistory(profile) {
  const shape = historyShape();
  profile.history = shape;
  const db = sqlite(profile.dbPath, { fileMustExist: true });
  const block = '本次会议讨论项目安排和文档确认。'.repeat(200);
  const paragraph = block.slice(0, Math.max(5, Math.floor(shape.length / shape.paragraphs)));
  const reply = (paragraph + '\n').repeat(shape.paragraphs);
  const now = Date.now() - 60_000;
  try {
    const task = db.prepare("INSERT INTO cowork_sessions(id,title,cwd,status,agent_id,created_at,updated_at) VALUES(?,?,?,'completed','main',?,?)");
    const message = db.prepare('INSERT INTO cowork_messages(id,session_id,type,content,created_at) VALUES(?,?,?,?,?)');
    db.transaction(() => {
      for (let i = 0; i < shape.sessions; i++) {
        const id = randomUUID();
        const name = i === 0 ? marker : '记录-' + i + ' ' + block.slice(0, Math.max(3, shape.titleLength - 7));
        const time = now - (shape.sessions - i) * 60_000;
        task.run(id, name, profile.cwd, time, time + 1000);
        message.run(randomUUID(), id, 'user', name, time);
        message.run(randomUUID(), id, 'assistant', i === 0 ? oldReply : reply, time + 1);
      }
    })();
  } finally {
    db.close();
  }
}

async function prepareScroll(client) {
  const center = await client.evaluate(() => {
    const flow = document.querySelector('[data-chat-flow]');
    const target = flow?.closest('[data-conversation-scroll]') ?? flow?.parentElement;
    if (!target || target.scrollHeight - target.clientHeight <= 140) throw new Error('No scrollable conversation');
    target.scrollTop = target.scrollHeight;
    window.dailyScroll = target;
    window.wheelDelta = 0;
    target.addEventListener('wheel', event => { window.wheelDelta += event.deltaY; }, { passive: true, capture: true });
    const rect = target.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const distance = () => client.evaluate(() => {
    const node = window.dailyScroll;
    if (!node.isConnected) throw new Error('Transcript replaced during wheel input');
    return node.scrollHeight - node.clientHeight - node.scrollTop;
  });
  await client.mouse.move(center.x, center.y);
  await delay(250);
  return distance;
}

async function verifyScroll(client) {
  const distance = await prepareScroll(client);
  const bottom = await distance();
  assert(Math.abs(bottom) <= 1);
  for (let i = 0; i < 16; i++) await client.mouse.wheel(0, -0.25);
  await delay(180);
  const moved = await distance() - bottom;
  await delay(400);
  const retained = await distance() - bottom;
  assert.equal(await client.evaluate(() => window.wheelDelta), -4);
  assert(Math.abs(moved - 4) <= 1 && Math.abs(retained - moved) <= 0.5,
    'Small wheel snapped back: ' + JSON.stringify({ moved, retained }));
  await client.mouse.wheel(0, -110);
  await until(async () => (await distance()) > 60, 'continue reading up', 2000);
  await delay(250);
  const midStart = await distance();
  for (let i = 0; i < 16; i++) await client.mouse.wheel(0, -0.25);
  await delay(300);
  const mid = await distance() - midStart;
  assert(Math.abs(mid - 4) <= 1, 'Unexpected movement in the middle: ' + mid);
  await client.mouse.wheel(0, 320);
  await until(async () => {
    if (Math.abs(await distance()) > 1) return false;
    return client.evaluate(() => !!document.querySelector('[data-chat-following-tail] [data-chat-flow]'));
  }, 'return to bottom and resume following', 3000);
  const floor = await distance();
  return { moved, retained, mid, floor };
}

async function verifyDaily({ desktop, profile, model, step, capture }) {
  const { page, input, rows, send, native } = desktop;
  const start = model.calls.length;
  const shape = profile.history;
  const check = async index => {
    const task = currentTask(desktop, titles[index]);
    await page.waitForFunction(id => document.querySelector('[data-workbench-composer]')?.dataset.workbenchComposer === id
      && document.querySelector('[data-workbench-transcript]')?.inert, task.id);
    await native().getByText(answer(index), { exact: true }).filter({ visible: true }).first().waitFor();
    await until(async () => await input().inputValue() === drafts[index], 'draft ' + index, 5000);
  };
  const select = async index => {
    await session(page, titles[index]).first().click();
    await check(index);
  };
  const search = async query => {
    await page.keyboard.press('ControlOrMeta+k');
    const box = page.getByRole('textbox', { name: '搜索任务' });
    await box.fill(query);
    await page.locator('[data-skin-task-search]').getByText(query, { exact: true }).first().click();
  };
  await step('A1 / A3 · 大量本地历史下连续办公和中文组合输入', async () => {
    assert.equal(rows("select count(*) n from cowork_sessions where status='completed'")[0].n, shape.sessions);
    for (const [index, title] of titles.entries()) {
      if (index) {
        await button(page.getByRole('complementary'), '新建任务').first().click();
        await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
      }
      const paragraphs = [15, 0, 80][index];
      model.reply('', { text: '核对本周待办，整理资料和跟进安排。\n\n'.repeat(paragraphs) + answer(index) });
      await send(title);
      await until(() => currentTask(desktop, title)?.status === 'completed', 'task ready');
      await waitMounted(desktop, title);
      if (index === 0) await compose(input(), drafts[index]);
      else await input().fill(drafts[index]);
      await check(index);
      assert.equal(model.calls.length - start, index + 1);
    }
    await capture(native(), 'daily-long');
    return { ...shape, startupMs: desktop.timeToInput, calls: model.calls.length - start };
  });
  await step('A1 / A9 · 短文与长文轻微上滑、回到底部、连续滚动', async () => {
    const long = await verifyScroll(native());
    const frames = await scrollFrames(native(), true);
    assert(frames.moved > 500);
    await select(0);
    const short = await verifyScroll(native());
    await capture(native(), 'daily-short');
    return { short, long, frames: summary(frames.intervals), wheel: frames.wheel, stalls: frames.intervals.filter(n => n > 50).length };
  });
  await step('A1 / A7 · 跨历史搜索、焦点和当前会话草稿', async () => {
    await native().getByText(answer(0), { exact: true }).first().click();
    await native().keyboard.press('ControlOrMeta+l');
    await until(() => input().evaluate(element => document.activeElement === element), 'focus composer');
    assert.equal(await input().inputValue(), drafts[0]);
    const started = performance.now();
    await search(marker);
    await transcript(page).getByText(oldReply).first().waitFor();
    assert.equal(await transcript(page).evaluate(n => n.inert), false);
    const oldestMs = Math.round(performance.now() - started);
    await capture(page, 'daily-history');
    await search(titles[0]);
    await check(0);
    return { oldestMs };
  });
  await step('A3 / A9 · 连点切换后目标、草稿、请求数一致', async () => {
    const rounds = Number(process.env.WORKBENCH_DAILY_ROUNDS || 6);
    assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 100);
    const samples = [];
    for (let round = 0; round < rounds; round++) {
      const final = (round + 1) % titles.length;
      const start = performance.now();
      for (const index of [(final + 1) % 3, (final + 2) % 3, final]) {
        await session(page, titles[index]).first().evaluate(node => node.click());
        await delay(30);
      }
      await check(final);
      samples.push(Math.round(performance.now() - start));
      assert.equal(await page.getByText('工作台加载失败，已保留当前对话。').count(), 0);
    }
    for (const index of [0, 1, 2]) await select(index);
    assert.equal(model.calls.length - start, titles.length);
    await capture(native(), 'daily-restored');
    return { switches: rounds * 3, batchMs: summary(samples), extraCalls: model.calls.length - start - titles.length };
  });
  await step('A3 / A9 · 流式长答复中轻微上滑后继续阅读，结束后可回底', async () => {
    const client = native();
    const end = '本周工作整理完毕';
    const part = '会议结束前核对排期、评审和交付文档。\n\n'.repeat(20) + '第一部分完成\n\n';
    const resume = Promise.withResolvers();
    model.reply(drafts[2], {
      text: part + '逐项整理下一阶段的工作和负责人。\n\n'.repeat(25) + end,
      split: part.length, resume: resume.promise,
    });
    const position = () => client.evaluate(() => {
      const node = window.dailyScroll;
      if (!node?.isConnected) throw new Error('Streaming conversation was replaced');
      const following = !!document.querySelector('[data-chat-following-tail] [data-chat-flow]');
      return { top: node.scrollTop, height: node.scrollHeight, following };
    });
    let distance;
    let reading;
    try {
      await input().press('Enter');
      await client.getByText('第一部分完成', { exact: true }).first().waitFor();
      distance = await prepareScroll(client);
      await until(async () => Math.abs(await distance()) <= 1 && (await position()).following, 'streaming tail', 5000);
      for (let i = 0; i < 16; i++) await client.mouse.wheel(0, -0.25);
      await until(async () => (await distance()) >= 3 && !(await position()).following, 'read away from the streaming tail', 3000);
      reading = await position();
      assert.equal(reading.following, false);
    } finally {
      resume.resolve();
    }
    await until(() => currentTask(desktop, titles[2])?.status === 'completed', 'finish streaming reply');
    await client.getByText(end, { exact: true }).first().waitFor();
    await delay(400);
    const done = await position();
    assert(done.height > reading.height + 200 && Math.abs(done.top - reading.top) <= 1,
      'Streaming displaced reader: ' + JSON.stringify({ reading, done }));
    await capture(client, 'daily-stream');
    await client.mouse.wheel(0, done.height);
    await until(async () => Math.abs(await distance()) <= 1 && (await position()).following, 'return after streaming', 3000);
    assert.equal(model.calls.length - start, titles.length + 1);
    return { growth: done.height - reading.height, displacement: done.top - reading.top, floor: await distance() };
  });
}

module.exports = { seedHistory, verifyDaily };
