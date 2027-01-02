// Opt-in macOS fixture. Exercise the official provider against our counter only.
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');
const { restartHost } = require('./recovery.cjs');
const { crashPreview } = require('./stability.cjs');

const title = 'WB CountLab';
const tool = 'cua_run_code';
const incrementIntervalMs = 1400;
const castDeadlineMs = 8000;
const lockedCode = 'SESSION_LOCKED';
const nativeCodes = new Set([
  lockedCode, 'STALE_SNAPSHOT', 'NATIVE_TIMEOUT', 'APP_ACCESS_DENIED', 'APP_ACCESS_REVOKED',
  'WINDOW_NOT_FOUND', 'ELEMENT_NOT_FOUND', 'SCREEN_CAPTURE_DENIED', 'ACCESSIBILITY_DENIED',
  'NATIVE_DISCONNECTED', 'NATIVE_CANCELLED',
]);

// Keep the probe local to the current CountLab turn. Reports may include
// fixed error codes and counters, never arbitrary tool output or UI text.
function countLabOutcome(calls, first) {
  if (first === undefined || !calls[first]) return 'not-sent';
  const response = calls[first + 1];
  if (!response) return 'awaiting-result';
  if (!Array.isArray(response.messages) || !Array.isArray(calls[first].messages)) return 'unmatched-result';
  const isResult = item => item?.role === 'tool' || item?.type === 'function_call_output';
  const id = item => item.call_id ?? item.tool_call_id;
  const prior = new Set(calls[first].messages.filter(isResult).map(id));
  const last = response.messages.findLast(item => isResult(item) && id(item) && !prior.has(id(item)));
  if (!last) return 'unmatched-result';
  const text = JSON.stringify(last.content ?? last.output ?? '');
  const code = text.match(/\b[A-Z][A-Z_]+\b/g)?.find(name => nativeCodes.has(name));
  if (code) return code;
  if (text.includes('CountLab window missing')) return 'missing-window';
  if (text.includes('Counter button missing')) return 'missing-button';
  if (text.includes('Counter dispatch failed')) return 'dispatch-failed';
  return 'tool-returned';
}

function operation(count, { observeBetweenClicks = false } = {}) {
  // AppCast stops at turn/end. Keep the restarted operation live for the
  // whole observation window, then let the counter finish exactly once.
  const firstIntervalMs = incrementIntervalMs + (observeBetweenClicks ? castDeadlineMs : 0);
  return {
    tool,
    args: {
      description: '只操作本地 CountLab 的加一按钮',
      code: [
        "const lab = await cua.getApp('com.lobsterai.scratch.countlab');",
        "const info = (await lab.getWindows()).find(w => w.title.includes('计数器'));",
        "if (!info) throw Error('CountLab window missing');",
        'const panel = await lab.getWindow(info.windowId);',
        'for (let i = 0; i < ' + count + '; i++) {',
        "  const node = (await panel.getAccessibilityTree()).split('\\n').find(l=>l.includes('AXButton \"加一\"'));",
        '  const id = node?.match(/\\[(\\d+)\\]/)?.[1];',
        "  if (!id) throw Error('Counter button missing');",
        "  if (!(await panel.invoke(id)).dispatched) throw Error('Counter dispatch failed');",
        `  await new Promise(resolve => setTimeout(resolve, i === 0 ? ${firstIntervalMs} : ${incrementIntervalMs}));`,
        '}',
        'inspect(await panel.getAccessibilityTree());',
      ].join('\n'),
    },
  };
}

async function verifyCua({ desktop, profile, model, step, capture, blocked, recordFailure }) {
  const { app, send, page } = desktop;
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  const labPath = process.env.WORKBENCH_COUNT_LAB;
  assert(labPath && labPath.endsWith('/CountLab.app'));
  const lab = spawn(path.join(labPath, 'Contents/MacOS/CountLab'));
  let log = '';
  lab.stdout.on('data', data => { log += String(data); });
  const value = () => Number([...log.matchAll(/^COUNT (\d+)/gm)].at(-1)?.[1] || 0);
  const idle = () => until(() => currentTask(desktop, title)?.status === 'completed', 'finished test operation');
  const metrics = () => app.evaluate(() => globalThis.workbenchFrameMetrics);
  // A live stream can have zero outstanding handles between frames.
  const verifyStopped = async () => {
    const end = await metrics();
    assert.equal(end.frames, end.released);
    await delay(1000);
    assert.deepEqual(await metrics(), end, 'Capture continued after turn end');
    return end;
  };
  // Capture counts, never message content or local IDs. A failure while
  // creating the initial session precedes any native authorization request.
  const firstReceipt = () => {
    const task = currentTask(desktop, title);
    const messages = task ? desktop.rows(
      "SELECT type FROM cowork_messages WHERE session_id=? AND type IN ('user','assistant')", task.id,
    ) : [];
    return {
      bound: !!task?.claude_session_id, requests: model.calls.length,
      users: messages.filter(row => row.type === 'user').length,
      replies: messages.filter(row => row.type === 'assistant').length,
    };
  };
  let initial;
  let attempt;
  try {
    await until(() => log.includes('READY'), 'CountLab');
    await app.evaluate(({ sharedTexture }) => {
      const metrics = globalThis.workbenchFrameMetrics = { frames: 0, released: 0 };
      const original = sharedTexture.importSharedTexture;
      sharedTexture.importSharedTexture = function (options) {
        const release = options.allReferencesReleased;
        metrics.frames++;
        options.allReferencesReleased = () => {
          metrics.released++;
          release();
        };
        return original.call(sharedTexture, options);
      };
    });
    await send(title);
    await idle();
    initial = firstReceipt();
    assert.deepEqual(initial, { bound: true, requests: 1, users: 1, replies: 1 });
    const nativeChat = await page.evaluate(() => window.electron.dshHost.nativeChat);
    let client = nativeChat ? page : await waitMounted(desktop, title);
    const checkPixels = async () => {
      if (!nativeChat) return;
      assert(!desktop.native(), 'An ordinary CUA task mounted the DSH workbench');
      await until(() => page.evaluate(() => {
        const canvas = document.querySelector('[data-native-cast] canvas');
        if (!canvas || !canvas.width || !canvas.height) return false;
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        let pale = 0, dark = 0;
        for (let i = 0; i < data.length; i += 100) {
          if (data[i + 1] > 205) pale++;
          if (data[i + 1] < 150) dark++;
        }
        return pale > 100 && dark > 20;
      }), 'CountLab pixels reached product canvas', 6000);
    };
    const registered = model.calls.at(-1).tools.map(t => t.name).filter(n => /cua|computer_use/.test(n));
    assert.deepEqual(registered, [tool]);
    const run = async (prompt, count, options) => {
      const before = model.calls.length;
      attempt = { before, count: value(), requested: count };
      // After a Host restart DSH can append another user-role context item.
      // Only match the current turn, never a prompt before a tool result.
      const matches = call => {
        if (!call.tools.some(t => t.name === tool)) return false;
        const { messages } = call;
        for (let i = messages.length - 1; i >= 0 && messages[i].role === 'user'; i--) {
          if (JSON.stringify(messages[i].content).includes(prompt)) return true;
        }
        return false;
      };
      model.reply(matches, operation(count, options));
      await send(prompt);
      await until(() => model.calls.length > before, 'CountLab provider received this turn');
      assert(matches(model.calls[before]), 'Expected the current CountLab instruction and the official tool');
    };
    const liveCast = async (previousCount, previousFrames, description) => {
      await until(() => value() > previousCount, 'real increment', 12_000);
      const start = performance.now();
      const observed = await until(async () => {
        const stats = await metrics();
        return stats.frames > previousFrames + 4 && stats;
      }, description, castDeadlineMs);
      await checkPixels();
      const elapsed = performance.now() - start;
      assert(elapsed <= castDeadlineMs, description);
      assert.equal(currentTask(desktop, title).status, 'running');
      return { castMs: Math.round(elapsed), newFrames: observed.frames - previousFrames, observedAt: value() };
    };
    const assertSingleApproval = async () => {
      const { dock, covered, english } = await page.evaluate(() => ({
        dock: Boolean(document.querySelector('.cowork-question-dock')),
        covered: Boolean(document.querySelector('img.pointer-events-none.h-full.w-full[src^="data:image/"]')),
        english: /Allow computer use to launch|Allow for this session|Always deny/.test(document.body.innerText),
      }));
      assert.deepEqual({ dock, covered, english }, { dock: nativeChat, covered: false, english: false },
        'Native application access must have one live localized card');
    };
    const authorize = async (decision, screenshot, remember = false) => {
      const dock = page.locator('.cowork-question-dock');
      const welcome = nativeChat ? dock.getByText('知道了', { exact: true }) : client.getByRole('button', { name: /^知道了/ });
      // DSH appends a live countdown to the deny button after the first tick.
      const choice = nativeChat ? dock.getByText(remember ? '始终允许' : decision, { exact: true }) : button(client, decision === '拒绝' ? /^拒绝(?:\s*\(\d+s\))?$/ : decision);
      const prompt = welcome.or(choice).first();
      await until(async () => locked() || await prompt.isVisible(), 'CountLab first prompt', 18_000);
      if (locked()) return;
      if (await welcome.isVisible()) await welcome.click();
      await until(async () => await choice.isVisible() || locked(), 'CountLab permission');
      if (locked()) return;
      if (nativeChat) await dock.getByText(/CountLab/).first().waitFor();
      else await client.getByText('CountLab', { exact: true }).first().waitFor();
      await assertSingleApproval();
      if (remember && !nativeChat) await client.getByText('记住对此应用的选择', { exact: true }).click();
      await capture(client, screenshot);
      await choice.click();
    };
    const locked = () => countLabOutcome(model.calls, attempt?.before) === lockedCode;
    await step('A6 · 单一官方执行器与首次引导', async () => {
      // A duplicate can flash between the first-use notice and the approval,
      // or while the two clients independently withdraw a settled request.
      const probe = await page.evaluateHandle(nativeChat => {
        let duplicate = false;
        const observer = new MutationObserver(() => {
          if (document.querySelectorAll('.cowork-question-dock').length > (nativeChat ? 1 : 0)) duplicate = true;
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return () => { observer.disconnect(); return duplicate; };
      }, nativeChat);
      try {
        await run('WB 拒绝操作', 1);
        await authorize('拒绝', 'deny');
        await idle();
        const duplicate = await probe.evaluate(finish => finish());
        assert.equal(duplicate, false, 'The desktop question dock flashed during a native CUA prompt');
        return { registered, initial, duplicate };
      } finally {
        await probe.dispose();
      }
    });
    if (locked()) {
      await step('A6 · 系统锁屏期间拦截原生操作', async () => {
        assert.equal(value(), 0);
        const { frames } = await metrics();
        assert.equal(frames, 0);
        return { code: lockedCode, count: value(), frames };
      });
      blocked.push('SESSION_LOCKED: CountLab deny, grant, cast, stop, resume, reconnect and revoke require an unlocked Mac');
      return;
    }
    await step('A6 · 应用授权拒绝后计数器保持原值', async () => {
      assert.match(JSON.stringify(model.calls.at(-1).messages.at(-1)), /APP_ACCESS_DENIED/);
      assert.equal(value(), 0);
      assert.deepEqual(await metrics(), { frames: 0, released: 0 });
    });
    await step('A6 · 授权计数器、投屏、停止和释放', async () => {
      await run('WB 授权计数器', 15);
      await authorize('允许', 'authorize', true);
      const cast = await liveCast(0, 0, 'native frames');
      await capture(client, 'cast');
      if (nativeChat) {
        const panel = page.locator('[data-native-cast]');
        const normal = await panel.boundingBox();
        await button(panel, '放大画面').click();
        await until(async () => (await panel.boundingBox())?.width > normal.width, 'larger cast viewport');
        await checkPixels();
        await capture(client, 'cast-large');
        await button(panel, '恢复画面大小').click();
        await until(async () => (await panel.boundingBox())?.width === normal.width, 'restored cast viewport');
        await checkPixels();
        // DSH permits a single frame-forwarding subscriber. A plugin workspace
        // opened during a live cast must not take over or detach that stream.
        // CountLab has no plugin result card. Open the same session preview
        // directly so this check doesn't require a dedicated header button.
        const viewId = await page.evaluate(async currentSessionId => {
          const viewId = crypto.randomUUID();
          const result = await window.electron.dshHost.workbench.preview({
            viewId, currentSessionId, nativeInput: false, panel: { source: 'toolbar' }, top: 48, left: 0, bottom: 0,
            language: 'zh', dark: false,
          });
          return result.ok && !result.useOriginal ? viewId : null;
        }, currentTask(desktop, title).id);
        assert(viewId, 'Failed to open the plugin workspace during casting');
        const workspace = await until(() => desktop.native(), 'explicit plugin workspace', castDeadlineMs);
        await workspace.locator('[data-lobster-plugin-panel]').waitFor({ state: 'attached', timeout: castDeadlineMs });
        assert.equal(await workspace.locator('[data-conversation-scroll], [data-composer-seat]').count(), 0);
        assert.equal(await workspace.evaluate(() => !!window.dshDesktop?.textures), false);
        const prior = await metrics();
        await until(async () => (await metrics()).frames > prior.frames + 4, 'native cast kept streaming', castDeadlineMs);
        cast.framesWithPlugin = (await metrics()).frames - prior.frames;
        assert(await page.evaluate(id => window.electron.dshHost.workbench.closePlugin(id), viewId));
        await until(() => !desktop.native(), 'release plugin workspace', 5000);
        await checkPixels();
      }
      // Synchronize to a fresh click. Capturing a frame can consume most of
      // the 1.4 s interval before the next action is due.
      const capturedAt = value();
      await until(() => value() > capturedAt, 'new CountLab increment before Stop', 5000);
      const stoppedAt = value();
      assert(stoppedAt < 15);
      await button(page, '停止').click();
      await until(() => currentTask(desktop, title)?.status !== 'running', 'stopped');
      await until(async () => {
        const { frames, released } = await metrics();
        return frames === released;
      }, 'released frame handles', 5000);
      await delay(1800);
      const stats = await verifyStopped();
      assert.equal(value(), stoppedAt);
      await capture(client, 'stopped');
      return { stoppedAt, ...cast, ...stats };
    });
    await step('A6 · 停止后用户主动续作', async () => {
      const before = value();
      await run('WB 继续计数', 1);
      await until(async () => {
        if (await button(client, '允许').isVisible()) await authorize('允许', 'resume-authorize');
        return value() > before;
      }, 'counter resumed', 15_000);
      await idle();
      assert.equal(value(), before + 1);
      return { before, after: value() };
    });
    await step('A6 · 投屏中断后重连同一任务，原生动作只执行一遍', async () => {
      const before = value();
      const calls = model.calls.length;
      const sessionId = currentTask(desktop, title).id;
      const prompt = 'WB 中断和重连';
      const count = 8;
      const prior = await metrics();
      await run(prompt, count);
      await until(async () => value() > before && (await metrics()).frames > prior.frames + 4, 'cast before crash');
      const interruptedAt = value();
      assert(interruptedAt < before + count);
      if (nativeChat) {
        await checkPixels();
        const panel = page.locator('[data-native-cast]');
        await button(panel, '收起').click();
        await panel.locator('canvas').waitFor({ state: 'detached' });
        await button(panel, '展开').click();
        await checkPixels();
        await button(page.getByRole('complementary'), '新建任务').first().click();
        await panel.waitFor({ state: 'detached' });
      } else await crashPreview(desktop, profile);
      const interrupted = await metrics();
      assert.equal(model.calls.length, calls + 1);
      const start = performance.now();
      if (nativeChat) await session(page, title).first().click();
      else {
        await button(page, '重试').click();
        client = await waitMounted(desktop, title);
      }
      assert.equal(currentTask(desktop, title).id, sessionId);
      await until(async () => (await metrics()).frames > interrupted.frames + 4, 'resumed cast', castDeadlineMs);
      await checkPixels();
      const reconnectMs = Math.round(performance.now() - start);
      // Measure the live state at reconnection. A HiDPI screenshot can take
      // several seconds, during which the final actions may legitimately finish.
      assert.equal(currentTask(desktop, title).status, 'running');
      await capture(client, 'reconnected');
      await idle();
      await until(async () => {
        const { frames, released } = await metrics();
        return frames === released;
      }, 'release after reconnect', 5000);
      const after = await metrics();
      assert.equal(value(), before + count);
      assert.equal(model.calls.length, calls + 2);
      const rows = desktop.rows("select count(*) n from cowork_messages where session_id=? and type='user' and content=?", sessionId, prompt);
      assert.equal(rows[0].n, 1);
      return { before, interruptedAt, after: value(), reconnectMs, interrupted, ...after, calls: model.calls.length - calls };
    });
    await step('A6 / A8 · 操作中重启 Host，旧动作结束，新投屏由用户发起', async () => {
      const before = value();
      const calls = model.calls.length;
      const task = currentTask(desktop, title);
      const prior = await metrics();
      const prompt = 'WB 计数中重启';
      await run(prompt, 20);
      await until(async () => value() > before && (await metrics()).frames > prior.frames + 4, 'cast before Host restart');
      const started = performance.now();
      if (nativeChat) {
        assert((await page.evaluate(() => window.electron.dshHost.restart()))?.ok);
        await until(() => page.evaluate(async () => (await window.electron.dshHost.getStatus()).phase === 'ready'), 'Host ready');
      } else client = await restartHost(desktop, title);
      const restartMs = Math.round(performance.now() - started);
      await until(() => currentTask(desktop, title).status !== 'running', 'interrupted operation');
      const interrupted = currentTask(desktop, title);
      assert.equal(task.id, interrupted.id);
      assert.equal(task.claude_session_id, interrupted.claude_session_id);
      const stoppedAt = value();
      assert(stoppedAt < before + 20, 'Expected interruption during execution');
      await delay(1800);
      const released = await metrics();
      assert.equal(stoppedAt, value());
      assert.equal(released.frames, released.released);
      assert.equal(model.calls.length - calls, 1);
      const saved = desktop.rows("select count(*) n from cowork_messages where session_id=? and type='user' and content=?", task.id, prompt);
      assert.equal(saved[0].n, 1);
      const resume = 'WB 用户确认重启后续作';
      await run(resume, 2, { observeBetweenClicks: true });
      const cast = await liveCast(stoppedAt, released.frames, 'new cast after Host restart');
      assert.equal(cast.observedAt, stoppedAt + 1, 'Expected live frames between the two requested clicks');
      await capture(client, 'host-restarted');
      await idle();
      await until(async () => {
        const { frames, released } = await metrics();
        return frames === released;
      }, 'frames after Host restart', 5000);
      await delay(500);
      const final = await verifyStopped();
      assert.equal(value(), stoppedAt + 2);
      assert.equal(model.calls.length - calls, 3);
      const resumed = desktop.rows("select count(*) n from cowork_messages where session_id=? and type='user' and content=?", task.id, resume);
      assert.equal(resumed[0].n, 1);
      return { restartMs, before, stoppedAt, status: interrupted.status, after: value(), ...cast, ...final };
    });
    await step('A6 · 在隔离 Host 撤销计数器授权，新会话重新询问并拒绝', async () => {
      const previous = value();
      await require('./cua-settings.cjs').revokeCountLab(desktop, capture);
      await button(page.getByRole('complementary'), '新建任务').first().click();
      const next = 'WB 撤销后确认';
      await send(next);
      await until(() => currentTask(desktop, next)?.status === 'completed', 'new session');
      if (!nativeChat) client = await waitMounted(desktop, next);
      await run('WB 撤销后请求计数', 1);
      await authorize('拒绝', 'deny-after-revoke');
      await until(() => currentTask(desktop, next)?.status === 'completed', 'revoked operation');
      assert.match(JSON.stringify(model.calls.at(-1).messages.at(-1)), /APP_ACCESS_DENIED/);
      assert.equal(value(), previous);
      return { before: previous, after: value() };
    });
  } catch (error) {
    const stats = await metrics().catch(() => null);
    if (!initial) {
      try { initial = firstReceipt(); } catch { /* Keep the original failure after process loss. */ }
    }
    recordFailure?.({
      initial,
      before: attempt?.count ?? null, requested: attempt?.requested ?? null, count: value(),
      outcome: countLabOutcome(model.calls, attempt?.before),
      frames: stats?.frames ?? null, released: stats?.released ?? null,
    });
    throw error;
  } finally {
    lab.kill();
  }
}

module.exports = { countLabOutcome, verifyCua };
