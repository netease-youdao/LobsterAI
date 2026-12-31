const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { until, launch, setEmergencyDisabled } = require('./desktop.cjs');
const { session, button, currentTask, waitMounted } = require('./sessions.cjs');

const original = 'classic';
const preview = 'workbench';
const titles = ['WB-性能-甲', 'WB-性能-乙'];
const readyText = title => title + ' 末轮内容';
const summary = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const p = n => sorted[Math.ceil(sorted.length * n) - 1];
  return { n: values.length, p50: p(0.5), p95: p(0.95), values };
};

async function seed({ desktop, model }, { mountFirstTurn = false } = {}) {
  for (const title of titles) {
    if (title !== titles[0]) {
      await button(desktop.page.getByRole('complementary'), '新建任务').first().click();
      await desktop.page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
    }
    for (let turn = 0; turn < 8; turn++) {
      const prompt = turn === 0 ? title : title + ' 文档核对 ' + turn;
      const part = '汇总本地工作台的交付进度，检查草稿、权限、历史与模型调用，核实当前智能体的待办事项。\n\n';
      // DSH can append a separate context message after the first user prompt.
      // This fixture sends sequentially, so bind to the next call and check both sides.
      const answer = '## ' + title + ' 第 ' + (turn + 1) + ' 轮\n\n' +
        part.repeat(15) + (turn === 7 ? readyText(title) : '结束 ' + turn);
      model.reply('', { text: answer, delay: 5 });
      const before = model.calls.length;
      await desktop.send(prompt);
      await until(() => model.calls.length > before && desktop.rows(
        'select status from cowork_sessions where title=?', title,
      )[0]?.status === 'completed', prompt);
      await until(() => button(desktop.page, '停止').count().then(n => n === 0), 'end of turn');
      assert.equal(model.calls.length, before + 1);
      assert(JSON.stringify(model.calls[before].messages).includes(prompt), 'Missing prompt ' + prompt);
      const stored = desktop.rows('SELECT count(*) n FROM cowork_messages WHERE session_id=? AND type=? AND content=?',
        currentTask(desktop, title).id, 'assistant', answer);
      assert.equal(stored[0].n, 1, 'Missing or duplicate reply for ' + prompt);
      if (mountFirstTurn && turn === 0) {
        // Ensure the preview opens the session while turn 1 is still within
        // the initial two-turn page so subsequent turns stream live without
        // leaving early turns unloaded on slower CI cold starts.
        const client = await waitMounted(desktop, title);
        await client.getByText(title + ' 第 1 轮', { exact: false }).first().waitFor();
      }
    }
  }
}

async function memory({ app, page, native }) {
  const pid = await page.evaluate(async () => (await window.electron.dshHost.getStatus()).pid);
  const preview = native?.();
  const shell = await app.browserWindow(page);
  const shellId = await shell.evaluate(win => win.webContents.id).finally(() => shell.dispose());
  // Only the local renderer roles leave the browser process. Count a shared
  // renderer once, even when more than one WebContents uses the same process.
  const processes = await app.evaluate(({ app, webContents }, { pid, shellId, previewOrigin }) => {
    const roles = new Map();
    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed()) continue;
      const url = wc.getURL();
      const role = wc.id === shellId ? 'shell'
        : previewOrigin && url.startsWith(previewOrigin + '/') ? 'preview' : null;
      if (!role) continue;
      const id = wc.getOSProcessId();
      const previous = roles.get(id);
      roles.set(id, previous && previous !== role ? 'shared' : role);
    }
    return app.getAppMetrics().filter(proc => proc.pid !== pid)
      .map(proc => ({ type: proc.type, role: roles.get(proc.pid), mib: Math.round(proc.memory.workingSetSize / 1024) }));
  }, { pid, shellId, previewOrigin: preview ? new URL(preview.url()).origin : null });
  const electron = processes.reduce((total, proc) => total + proc.mib, 0);
  // Electron's metrics omit the separately spawned DSH host.
  if (process.platform === 'win32') return { electron, processes };
  assert(Number.isSafeInteger(pid) && pid > 0);
  const host = Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1024);
  assert(host > 0);
  return { total: electron + host, electron, host, processes };
}

// Runs in the page. Chromium can acknowledge the final mouse.wheel call
// before the trusted wheel event reaches this scrollport. Keep the original
// 90 intervals and movement sample fixed. Give only that last event up to
// two rendering opportunities to arrive, without sending input again.
async function waitForScrollFrame({ intervals, wheel }, count) {
  while (intervals.length < count) await new Promise(requestAnimationFrame);
  if (count !== 90 || wheel.up !== 4500 || wheel.down !== 4200) return;
  wheel.delivery = { downAtEnd: wheel.down, extraFrames: 0 };
  while (wheel.down === wheel.delivery.downAtEnd && wheel.delivery.extraFrames < 2) {
    await new Promise(requestAnimationFrame);
    wheel.delivery.extraFrames++;
  }
}

// DSH holds the last visible answer still while a page is prepended. A
// direct scrollTop assignment is treated as layout drift until the next
// wheel, key or pointer input. Drive the actual scrollport with Chromium
// wheel events. Sample consecutive frames independently of driver latency.
async function scrollFrames(client, enabled) {
  const probe = await client.evaluateHandle(workbench => {
    const transcript = document.querySelector('[data-workbench-transcript]');
    const target = workbench
      ? document.querySelector('[data-chat-flow]')?.closest('[data-conversation-scroll]')
      : Array.from(transcript?.querySelectorAll('div') ?? []).filter(el =>
        el.scrollHeight - el.clientHeight > 600 && el.clientHeight > 120 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)
      ).sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    if (!target || target.clientHeight <= 120 || target.scrollHeight - target.clientHeight <= 600) {
      throw new Error('Long transcript did not provide a scrollport');
    }
    const box = target.getBoundingClientRect();
    const intervals = [];
    const wheel = { up: 0, down: 0 };
    const observe = event => {
      if (!event.isTrusted) return;
      if (event.deltaY < 0) wheel.up -= event.deltaY;
      else wheel.down += event.deltaY;
    };
    let start;
    let moved = 0;
    let last;
    let frame;
    const tick = now => {
      if (last !== undefined) intervals.push(Math.round(now - last));
      last = now;
      moved = Math.max(moved, Math.abs(target.scrollTop - start));
      if (intervals.length < 90) frame = requestAnimationFrame(tick);
    };
    return {
      // Aim at the gutter so an embedded editor cannot consume the gesture.
      point: { x: box.left + 10, y: box.top + box.height / 2 },
      begin() {
        start = target.scrollTop;
        target.addEventListener('wheel', observe, { passive: true, capture: true });
        frame = requestAnimationFrame(tick);
      },
      intervals, wheel,
      finish() {
        cancelAnimationFrame(frame);
        target.removeEventListener('wheel', observe, true);
        if (!target.isConnected) throw new Error('Transcript was replaced during scroll');
        return { intervals, moved, wheel: { ...wheel, moved } };
      },
    };
  }, enabled);
  let data;
  try {
    const { x, y } = await probe.evaluate(state => state.point);
    await client.mouse.move(x, y);
    await probe.evaluate(state => state.begin());
    // Both interfaces get the same 4,500 CSS px in each direction. Batch
    // three frames per input so a round trip to Playwright fits in the gap.
    for (let frame = 0; frame < 90; frame += 3) {
      await client.mouse.wheel(0, frame < 45 ? -300 : 300);
      await probe.evaluate(waitForScrollFrame, frame + 3);
    }
  } finally {
    data = await probe.evaluate(state => state.finish()).finally(() => probe.dispose());
  }
  assert.equal(data.intervals.length, 90);
  assert.equal(data.wheel.up, 4500, 'Incomplete upward wheel input on the transcript');
  assert.equal(data.wheel.down, 4500, 'Incomplete downward wheel input on the transcript');
  return data;
}

async function measure(desktop, enabled) {
  const { page, native } = desktop;
  const host = await page.evaluate(async () => {
    const { phase, startedAt } = await window.electron.dshHost.getStatus();
    return { phase, startedAt };
  });
  const elapsed = [];
  const firstReadable = [];
  const switches = Number(process.env.WORKBENCH_SWITCHES || 24);
  assert(Number.isInteger(switches) && switches >= 8 && switches <= 200);
  const open = async title => {
    const item = session(page, title);
    const id = currentTask(desktop, title).id;
    // Start at the click, not at Playwright's actionability check. The original
    // transcript can be read and the composer used while Chromium is starting.
    await item.evaluate((element, { id, text, enabled }) => {
      element.addEventListener('click', () => {
        const start = performance.now();
        window.sample = { start };
        const check = () => {
          const host = document.querySelector('[data-workbench-transcript]');
          const selected = !enabled || document.querySelector('[data-workbench-composer]')?.dataset.workbenchComposer === id;
          if (selected && host && (host.inert || host.textContent.includes(text))) {
            window.sample.readable = Math.round(performance.now() - start);
          } else if (performance.now() - start < 12000) requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }, { once: true, capture: true });
    }, { id, text: readyText(title), enabled });
    await item.click();
    await page.waitForFunction(isPreview => window.sample?.readable !== undefined &&
      (!isPreview || document.querySelector('[data-workbench-transcript]')?.inert), enabled, { timeout: 15_000 });
    if (enabled) {
      await native().waitForFunction(text => document.body.innerText.includes(text), readyText(title), { timeout: 10_000 });
    }
    await desktop.input().focus();
    assert(await desktop.input().evaluate(n => n === document.activeElement));
    const result = await page.evaluate(() => ({
      readable: window.sample.readable, ready: Math.round(performance.now() - window.sample.start),
    }));
    firstReadable.push(result.readable);
    return result.ready;
  };
  const initial = await open(titles[0]);
  const click = await page.evaluate(() => performance.timeOrigin + window.sample.start);
  // Keep raw click-to-use timings even when the click beat the Host. Query its
  // start time after the first open only if it was not available at the click.
  const startedAt = host.startedAt || (enabled && await page.evaluate(async () =>
    (await window.electron.dshHost.getStatus()).startedAt));
  const openTimeline = { initialPhase: host.phase, readable: firstReadable[0],
    hostStarted: startedAt ? Math.round(startedAt - click) : null };
  if (enabled) {
    Object.assign(openTimeline, await native().evaluate(({ click, initial }) => {
      const offset = performance.timeOrigin - click;
      const nav = performance.getEntriesByType('navigation')[0];
      const resources = performance.getEntriesByType('resource');
      const rpc = resources.filter(entry => new URL(entry.name).pathname.startsWith('/api/'));
      const at = t => t === undefined ? null : Math.round(t + offset);
      // The first response may be an empty preheat snapshot. Keep the last
      // response observed by the end of the click separate from that baseline.
      const lists = rpc.filter(entry => new URL(entry.name).pathname === '/api/session/list')
        .map(entry => at(entry.responseEnd)).filter(end => end !== null && end <= initial).sort((a, b) => a - b);
      return {
        navigation: at(0), request: at(nav?.requestStart), responseStart: at(nav?.responseStart),
        response: at(nav?.responseEnd), dom: at(nav?.domContentLoadedEventEnd),
        scriptReady: at(nav?.domInteractive), load: at(nav?.loadEventEnd),
        firstRpc: at(rpc[0]?.startTime), assets: resources.length - rpc.length, rpc: rpc.length,
        firstSessionList: lists[0], lastSessionList: lists.at(-1), listResponses: lists.length,
        createRequests: rpc.filter(entry => new URL(entry.name).pathname === '/api/session/create').length,
        resources: resources.map(entry => ({
          type: new URL(entry.name).pathname.replace(/\b[\da-f-]{20,}\b/gi, '*').slice(0, 100),
          start: at(entry.startTime), firstByte: at(entry.responseStart),
          end: at(entry.responseEnd), size: entry.decodedBodySize,
        })),
      };
    }, { click, initial }));
    assert(Number.isFinite(openTimeline.firstSessionList), 'Expected a scoped session list before interaction');
    assert.equal(openTimeline.createRequests, 0, 'History preview tried to create a workspace draft');
    openTimeline.previewLeadMs = -openTimeline.navigation;
    openTimeline.navigationToListMs = openTimeline.firstSessionList - openTimeline.navigation;
    openTimeline.remainingAfterListMs = initial - Math.max(0, openTimeline.lastSessionList);
  }
  await open(titles[1]);
  const before = await memory(desktop);
  const samples = [];
  for (let i = 0; i < switches; i++) {
    elapsed.push(await open(titles[i % 2]));
    if (i === 0 && enabled) {
      const switchStart = await page.evaluate(() => performance.timeOrigin + window.sample.start);
      openTimeline.warm = await native().evaluate(start => performance.getEntriesByType('resource')
        .filter(entry => entry.startTime + performance.timeOrigin >= start && new URL(entry.name).pathname.startsWith('/api/'))
        .map(entry => ({
          rpc: new URL(entry.name).pathname.replace(/\b[\da-f-]{20,}\b/gi, '*').slice(0, 100),
          start: Math.round(entry.startTime + performance.timeOrigin - start),
          end: Math.round(entry.responseEnd + performance.timeOrigin - start),
        })), switchStart);
    }
    if ((i + 1) % 8 === 0) samples.push(await memory(desktop));
  }
  const frames = await scrollFrames(enabled ? native() : page, enabled);
  assert(frames.moved > 500);
  const loaded = await memory(desktop);
  // Keep the closed-memory sample comparable with earlier runs that exited the client.
  if (enabled) await setEmergencyDisabled(desktop, true);
  await button(page.getByRole('complementary'), '新建任务').first().click();
  await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
  await delay(1200);
  const closed = await memory(desktop);
  assert.deepEqual(desktop.errors, []);
  return {
    startup: desktop.timeToInput, initial, openTimeline, firstReadable, elapsed, frames: summary(frames.intervals), wheel: frames.wheel,
    stalls: frames.intervals.filter(n => n > 50).length, memoryMiB: { before, samples, loaded, closed },
  };
}

// Reproduce the Host's slot announcement before timed launches. A full
// inventory here makes the Host resolve every bundled plugin synchronously.
async function checkSidebarRefresh({ app, page }) {
  const { DshHostIpc } = require('../../dist-electron/shared/dshEngine/hostConstants.js');
  const result = await page.evaluateHandle(() => {
    const state = { plugins: null };
    window.addEventListener('dsh:pluginsChanged', event => {
      state.plugins = event.detail.plugins;
    }, { once: true });
    return state;
  });
  const owner = await app.browserWindow(page);
  try {
    await owner.evaluate((win, channel) => win.webContents.send(channel, {}), DshHostIpc.PluginsChanged);
    const refreshed = await until(() => result.evaluate(({ plugins }) => plugins && ({
      extensions: plugins.length, managed: plugins.filter(plugin => plugin.managed).map(plugin => plugin.name),
    })), 'sidebar plugin refresh', 10_000);
    assert.deepEqual(refreshed.managed, [], 'Sidebar refresh requested managed bundles');
    return refreshed;
  } finally {
    await owner.dispose();
    await result.dispose();
  }
}

// Alternate full launches on the same database. Only the control process
// disables the workbench at startup. Neither mode changes saved preferences.
async function verifyPerformance({ desktop, profile, model, step }) {
  await step('A9 · 生成两条长对话', async () => {
    await seed({ desktop, model });
    return { sidebarRefresh: await checkSidebarRefresh(desktop) };
  });
  const expected = model.calls.length;
  const samples = { [original]: [], [preview]: [] };
  const rounds = Number(process.env.WORKBENCH_ROUNDS || 3);
  assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 50);
  let current = desktop;
  const schedule = Array.from({ length: rounds }, () => [original, preview]).flat();
  try {
    for (const mode of schedule) {
      const enabled = mode === preview;
      await current.shutdown();
      current = await launch(profile, model, { disabled: !enabled });
      await step('A9 · ' + mode + ' ' + (samples[mode].length + 1), async () => {
        const row = await measure(current, enabled);
        samples[mode].push(row);
        assert.equal(model.calls.length, expected);
        return row;
      });
    }
    await step('A9 · 进程启动与热切换毫秒', () => Object.fromEntries(Object.entries(samples).map(([key, rows]) => [
      key, { startup: summary(rows.map(r => r.startup)), initial: summary(rows.map(r => r.initial)),
        initialReadable: summary(rows.map(r => r.firstReadable[0])),
        readable: summary(rows.flatMap(r => r.firstReadable.slice(2))), switch: summary(rows.flatMap(r => r.elapsed)) },
    ])));
  } finally {
    await current.shutdown();
  }
}

module.exports = { verifyPerformance, memory, scrollFrames, waitForScrollFrame, summary, seed, titles };
