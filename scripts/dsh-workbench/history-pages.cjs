'use strict';
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./desktop.cjs');
const { session, button, waitMounted, currentTask } = require('./sessions.cjs');
const { seed, titles, memory, scrollFrames } = require('./performance.cjs');

const short = 'WB-短答分页';
const shortTurns = 16;
const home = async page => {
  await button(page.getByRole('complementary'), '新建任务').first().click();
  await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
};

// Sample the host from the click, including the time before the first native
// frame. Checking only the DSH document misses a flash of local file cards.
async function selectHistory(desktop, title, last) {
  const id = currentTask(desktop, title).id;
  const target = session(desktop.page, title).first();
  await target.evaluate((node, { id, last }) => node.addEventListener('click', () => {
    window.historyClick = performance.now();
    const sample = window.historyOpen = { localFrames: 0, blankAfterContent: false, waitingFrames: 0 };
    const observe = () => {
      if (window.historyOpen !== sample || performance.now() - window.historyClick > 30_000) return;
      const host = document.querySelector('[data-workbench-transcript]');
      const selected = document.querySelector('[data-workbench-composer]')?.dataset.workbenchComposer === id;
      if (selected && host?.inert) return;
      if (selected && host?.getAttribute('aria-busy') === 'true') sample.waitingFrames++;
      if (selected && host?.querySelector('[data-turn-index]') && host.textContent.includes(last)) {
        sample.localFrames++;
        sample.localMs ??= Math.round(performance.now() - window.historyClick);
      } else if (sample.localFrames) sample.blankAfterContent = true;
      requestAnimationFrame(observe);
    };
    requestAnimationFrame(observe);
  }, { capture: true, once: true }), { id, last });
  await target.click();
  return id;
}

async function checkHistoryOpen(page) {
  assert.equal(await page.evaluate(() => window.historyOpen.localFrames), 0,
    'The local transcript appeared before the native history was ready');
}

const open = async (desktop, title) => {
  await selectHistory(desktop, title, title + ' 末轮内容');
  const client = await waitMounted(desktop, title);
  await checkHistoryOpen(desktop.page);
  await client.getByText(title + ' 末轮内容', { exact: false }).first().waitFor();
  return client;
};
async function previewCache(desktop, client) {
  const data = await desktop.app.evaluate(async ({ webContents }, origin) => {
    const views = webContents.getAllWebContents().filter(w => !w.isDestroyed() && w.getURL().startsWith(origin + '/'));
    if (views.length !== 1) throw new Error('Expected exactly one live workbench preview');
    const { session } = views[0];
    return { persistent: session.isPersistent(), bytes: await session.getCacheSize() };
  }, new URL(client.url()).origin);
  assert.deepEqual(data, { persistent: false, bytes: 0 });
  return data;
}

const headings = client => client.locator('[data-chat-flow] h2');
const allTurns = async (client, title, count) => {
  const list = headings(client);
  await until(async () => (await list.count()) === count, title + ' all turns');
  assert.deepEqual(await list.allTextContents(), Array.from({ length: count }, (_, i) => title + ' 第 ' + (i + 1) + ' 轮'));
};

async function preparePages(context) {
  const { desktop, model } = context;
  await seed(context);
  await home(desktop.page);
  for (let index = 1; index <= shortTurns; index++) {
    const answer = '## ' + short + ' 第 ' + index + ' 轮' + (index === shortTurns ? '\n\n' + short + ' 末轮内容' : '');
    const title = index === 1 ? short : short + ' ' + index;
    const before = model.calls.length;
    model.reply('', { text: answer, delay: 5 });
    await desktop.send(title);
    await until(() => model.calls.length > before &&
      desktop.rows('select status from cowork_sessions where title=?', short)[0]?.status === 'completed', title);
    await until(() => button(desktop.page, '停止').count().then(n => n === 0), 'short reply');
    assert.equal(model.calls.length, before + 1);
    assert.equal(desktop.rows('select count(*) n from cowork_messages where session_id=? and type=? and content=?',
      currentTask(desktop, short).id, 'assistant', answer)[0].n, 1);
  }
  assert.equal(model.calls.length, 16 + shortTurns);
}

// The trusted composer remains usable while the native history is loading.
async function typeDuringOpen(desktop, title, draft, last) {
  const { page, input } = desktop;
  const id = await selectHistory(desktop, title, last);
  await page.waitForFunction(id => {
    const host = document.querySelector('[data-workbench-transcript]');
    return document.querySelector('[data-workbench-composer]')?.dataset.workbenchComposer === id
      && host && (host.inert || host.getAttribute('aria-busy') === 'true' || host.querySelector('[data-turn-index]'));
  }, id);
  await input().focus();
  await page.keyboard.insertText(draft);
  assert.equal(await input().inputValue(), draft);
  return id;
}

async function openWithDraft(desktop, title, draft) {
  const { page, input } = desktop;
  await typeDuringOpen(desktop, title, draft, title + ' 末轮内容');
  const { DshHostPhase } = require('../../dist-electron/shared/dshEngine/hostConstants.js');
  const phase = await page.evaluate(async () => (await window.electron.dshHost.getStatus()).phase);
  const keyboard = await input().evaluate(el => {
    el.setSelectionRange(1, 4, 'backward');
    return {
      typedMs: Math.round(performance.now() - window.historyClick),
      beforeAttach: !document.querySelector('[data-workbench-transcript]').inert,
    };
  });
  const client = await waitMounted(desktop, title);
  // On a cold restart, the already loaded local reply may be visible
  // throughout startup. Never drop it for an empty intermediate frame.
  const sample = await page.evaluate(() => window.historyOpen);
  if (phase !== DshHostPhase.Ready) assert(sample.localFrames > 0, 'Cold startup hid the selected local reply');
  assert.equal(sample.waitingFrames, 0, 'The first history was covered by the switch placeholder');
  assert.equal(sample.blankAfterContent, false);
  keyboard.localMs = sample.localMs;
  await client.getByText(title + ' 末轮内容', { exact: false }).first().waitFor();
  assert.equal(await input().inputValue(), draft);
  assert.deepEqual(await input().evaluate(el => [
    el === document.activeElement, el.selectionStart, el.selectionEnd, el.selectionDirection,
  ]), [true, 1, 4, 'backward']);
  keyboard.confirmedMs = await page.evaluate(() => Math.round(performance.now() - window.historyClick));
  assert(keyboard.typedMs > 0 && keyboard.confirmedMs >= keyboard.typedMs);
  return { client, keyboard };
}

async function verifyPages({ desktop, step, capture, model }) {
  const count = model.calls.length;
  let selectorWarnings = 0;
  const observe = entry => {
    if (entry.type() === 'warning' && entry.text().includes('returned a different result when called with the same parameters')) {
      selectorWarnings++;
    }
  };
  desktop.page.on('console', observe);
  await step('A9 · 首页空闲释放预览，恢复历史和龙虾草稿', async () => {
    const draft = '暂停撰写，返回时保留此草稿';
    const { client, keyboard } = await openWithDraft(desktop, titles[0], draft);
    const loaded = await memory(desktop);
    assert(loaded.processes.some(p => p.role === 'preview'));
    const initialCache = await previewCache(desktop, client);
    await home(desktop.page);
    await delay(500);
    assert(!client.isClosed(), 'A brief visit to Home must not destroy the renderer');
    const start = performance.now();
    await until(() => client.isClosed() && !desktop.native(), 'unused preview renderer to close', 45_000);
    const releasedMs = Math.round(performance.now() - start);
    await delay(1200);
    const idle = await memory(desktop);
    assert(!idle.processes.some(p => p.role === 'preview'));
    await session(desktop.page, titles[0]).first().hover();
    const warm = await until(() => desktop.native(), 'restart on history intent', 6000);
    assert.notEqual(warm, client);
    // The preview that displayed the first reply has been destroyed.
    // Hovering creates a new client, not a warm conversation switch.
    await selectHistory(desktop, titles[0], titles[0] + ' 末轮内容');
    const restored = await waitMounted(desktop, titles[0]);
    assert.equal(restored, warm);
    const reopened = await desktop.page.evaluate(() => window.historyOpen);
    assert.equal(reopened.waitingFrames, 0, 'Rewarmed view hid the local transcript');
    assert.equal(reopened.blankAfterContent, false);
    await restored.getByText(titles[0] + ' 末轮内容', { exact: false }).first().waitFor();
    assert.equal(await desktop.input().inputValue(), draft);
    assert.equal(model.calls.length, count);
    return { keyboard, loaded, idle, releasedMs, reopened, initialCache, restoredCache: await previewCache(desktop, restored) };
  });
  await step('A9 · 首屏只读末两轮，加载并定位第一轮，返回末尾', async () => {
    const client = desktop.native();
    const title = titles[0];
    const initial = await headings(client).allTextContents();
    assert.deepEqual(initial, [title + ' 第 7 轮', title + ' 第 8 轮']);
    await capture(client, 'latest-two-turns');
    const jump = button(client, '加载并跳转到第 1 轮');
    await jump.focus();
    assert(await jump.evaluate(mark => {
      const style = getComputedStyle(mark, '::before');
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      return document.activeElement === mark && (reduced
        ? style.transitionDuration === '0s'
        : style.transitionProperty === 'transform' && parseFloat(style.transitionDuration) > 0);
    }), 'The turn rail must keep keyboard focus and respect motion preferences');
    await jump.click();
    await allTurns(client, title, 8);
    const first = headings(client).first();
    await until(() => first.evaluate(el => {
      const y = el.getBoundingClientRect().top;
      return y > 0 && y < innerHeight;
    }), 'visible first answer');
    await capture(client, 'earliest-turn');
    const top = () => first.evaluate(el => el.getBoundingClientRect().top);
    const revisit = async () => {
      await open(desktop, titles[1]);
      assert.equal(await open(desktop, title), client);
      await allTurns(client, title, 8);
    };
    const beginning = () => first.evaluate(el => {
      const scroll = el.closest('[data-conversation-scroll]');
      const user = scroll?.querySelector('[data-chat-flow-kind="user"]');
      return {
        y: el.getBoundingClientRect().top,
        promptVisible: !!user && user.getBoundingClientRect().top >= scroll.getBoundingClientRect().top,
        scrollTop: scroll?.scrollTop,
        historyRow: !!scroll?.querySelector('[data-chat-history]'),
      };
    });
    const start = await beginning();
    await revisit();
    // A complete initial page can omit the leading history row. With the
    // same row, check the semantic anchor. Without it, expect the top edge.
    const returned = await until(async () => {
      const value = await beginning();
      return value.promptVisible && value.y > 0 && value.y < 500
        && (start.historyRow === value.historyRow ? Math.abs(value.y - start.y) < 3 : value.scrollTop < 3)
        && value;
    }, 'returned to the beginning of the first turn');
    await capture(client, 'restored-first-turn');
    await client.mouse.move(420, 340);
    await client.mouse.wheel(0, 420);
    await until(async () => (await top()) < -80, 'scroll into the first answer');
    // DSH samples the active reading anchor every 500 ms.
    await delay(600);
    const position = await top();
    await revisit();
    const restored = await until(async () => {
      const y = await top();
      return Math.abs(y - position) < 3 && y;
    }, 'reading position within the first answer at ' + position);
    await button(client, '回到底部').click();
    await until(() => client.evaluate(() => !!document.querySelector('[data-chat-following-tail] [data-chat-flow]')),
      'resumed following tail');
    assert.equal(model.calls.length, count);
    return { initial: initial.length, recovered: await headings(client).count(), start, returned, position, restored };
  });
  await step('A9 · 普通加载更早和短回复会话都能读取完整历史', async () => {
    const result = [];
    for (const [title, n] of [[titles[1], 8], [short, shortTurns]]) {
      // An unscrollable tail can be filled before the click promise resolves.
      // Observe the chosen task from the first native commit, including pages
      // that finish between Playwright's polling ticks.
      const client = desktop.native();
      const { WorkbenchIpc } = require('../../dist-electron/shared/dshEngine/workbench.js');
      const probe = await client.evaluateHandle(({ prefix, reply }) => {
        const groups = [];
        const note = () => {
          const rows = Array.from(document.querySelectorAll('[data-chat-flow] h2'), el => el.textContent)
            .filter(value => value.startsWith(prefix));
          if (rows.length > (groups.at(-1)?.length ?? 0)) groups.push(rows);
        };
        // Record the handoff itself. A later text assertion alone misses a
        // visible loading frame and a second scroll when short replies fill.
        const handoffs = [];
        const onReply = event => {
          if (event.source !== window || event.data?.type !== reply || !event.data.matched) return;
          const viewport = document.querySelector('[data-slot="main.conversation"] [data-conversation-scroll]');
          const titles = Array.from(viewport?.querySelectorAll('[data-chat-flow] h2') ?? [], el => el.textContent)
            .filter(value => value.startsWith(prefix));
          handoffs.push({
            turns: titles.length, last: titles.at(-1), height: viewport?.clientHeight,
            gap: viewport && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
          });
        };
        window.addEventListener('message', onReply);
        const observer = new MutationObserver(note);
        observer.observe(document.body, { childList: true, subtree: true });
        note();
        return { groups, observer, handoffs, onReply };
      }, { prefix: title + ' 第 ', reply: WorkbenchIpc.Reply });
      assert.equal(await open(desktop, title), client);
      const handoffs = await probe.evaluate(({ handoffs, onReply }) => {
        window.removeEventListener('message', onReply);
        return handoffs;
      });
      assert.equal(handoffs.length, 1, 'Expected one history handoff for ' + title);
      const [handoff] = handoffs;
      assert.equal(handoff.last, title + ' 第 ' + n + ' 轮');
      assert.equal(handoff.turns, title === short ? 8 : 2);
      assert(handoff.height > 0 && Math.abs(handoff.gap) < 3, 'Initial reading position: ' + JSON.stringify(handoff));
      if (title === short) {
        // No click or wheel event. Two small replies leave no scroll range.
        await until(async () => (await headings(client).count()) === 8, 'fill the first short history page');
        await until(() => client.evaluate(() => {
          const scroll = document.querySelector('[data-conversation-scroll]');
          return scroll && scroll.querySelector('[data-chat-following-tail] [data-chat-flow]')
            && scroll.scrollHeight > scroll.clientHeight && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 3;
        }), 'scrollable short history following the tail');
        await capture(client, 'short-history-filled');
      }
      const beforeManual = await headings(client).count();
      let loaded = beforeManual;
      const loadButton = client.locator('[data-chat-history] button');
      while (loaded < n) {
        // Scrolling the history button into view can trigger DSH's near-top
        // auto-loader and load the remaining turns (disabling the button with
        // "已到会话开头") before a subsequent click lands.
        await loadButton.scrollIntoViewIfNeeded();
        if (await loadButton.isEnabled()) {
          await loadButton.click({ timeout: 2000 }).catch(error => {
            if (!String(error?.message || '').includes('Timeout')) throw error;
          });
        }
        await until(async () => (await headings(client).count()) > loaded, 'older turns in ' + title);
        loaded = await headings(client).count();
      }
      await allTurns(client, title, n);
      const groups = await probe.evaluate(({ groups, observer }) => {
        observer.disconnect();
        return groups;
      });
      await probe.dispose();
      const pages = groups.map(rows => rows.length);
      for (const rows of groups) {
        assert.deepEqual(rows, Array.from({ length: rows.length }, (_, i) =>
          title + ' 第 ' + (n - rows.length + i + 1) + ' 轮'));
      }
      if (title === short) {
        // Scrolling the "load earlier" button into view can trigger DSH's
        // near-top auto-fetch (+4 turns) before the click (+6 turns) lands.
        assert(
          JSON.stringify(pages) === JSON.stringify([2, 8, 14, shortTurns])
            || JSON.stringify(pages) === JSON.stringify([2, 8, 12, shortTurns]),
          'Unexpected short history page sequence: ' + JSON.stringify(pages),
        );
      }
      // After a manual prepend, verify that a real reading gesture can
      // release the anchor and scroll the same document in both directions.
      const { wheel, moved } = await scrollFrames(client, true);
      assert(moved > 500);
      result.push({ initial: pages[0], handoff, beforeManual, recovered: n, pages, wheel });
    }
    await home(desktop.page);
    assert.equal(await desktop.page.evaluate(() => window.electron.dshHost.workbench.releaseIdlePreview()), false,
      'Manual reading must keep the preview alive');
    assert(desktop.native() && !desktop.native().isClosed());
    desktop.page.off('console', observe);
    assert.equal(selectorWarnings, 0, 'Session selectors must keep stable references');
    assert.equal(model.calls.length, count);
    return result;
  });
}

// This is a separate probe. Sending changes the next turn and the timeline,
// so never include it in the two immutable conversations used by A9.
async function verifyFirstSend({ desktop, model, step, capture }, relaunch) {
  const rounds = Number(process.env.WORKBENCH_ROUNDS || 2);
  assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 30);
  await step('首开发送 · 准备两条八轮历史', async () => {
    await seed({ desktop, model });
  });
  const last = titles.map(title => title + ' 末轮内容');
  for (let n = 0; n < rounds; n++) {
    const current = await relaunch(null, { reuseWorkingDirectory: true });
    await step('首开发送 · 重启后直接提交第 ' + (n + 1) + ' 次', async () => {
      const index = n % 2;
      const title = titles[index];
      const prompt = '首屏立即发送 ' + n;
      const answer = '已收到首屏消息 ' + n;
      const { input, page, rows } = current;
      const before = model.calls.length;
      model.reply('', { text: answer, delay: 25 });
      const id = await typeDuringOpen(current, title, prompt, last[index]);
      const state = await input().evaluate((el, text) => {
        const sinceClick = () => Math.round(performance.now() - window.historyClick);
        const sample = window.firstSend = { typedMs: sinceClick() };
        el.addEventListener('keydown', event => {
          if (event.key !== 'Enter') return;
          sample.enterMs = sinceClick();
          const host = document.querySelector('[data-workbench-transcript]');
          sample.beforeAttach = !host.inert;
          const check = () => {
            if (host.inert || !host.isConnected || sinceClick() > 15_000) return;
            if (!host.textContent.includes(text)) return requestAnimationFrame(check);
            const bounds = host.getBoundingClientRect();
            const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              if (!node.data.includes(text) || !node.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const rect = range.getBoundingClientRect();
              if (rect.height && rect.width && rect.bottom > bounds.top && rect.top < bounds.bottom
                && rect.left < bounds.right && rect.right > bounds.left) {
                sample.localEchoMs = sinceClick();
                return;
              }
            }
            requestAnimationFrame(check);
          };
          if (sample.beforeAttach) requestAnimationFrame(check);
        }, { once: true, capture: true });
        return window.electron.dshHost.getStatus().then(status => status.phase);
      }, prompt);
      await input().press('Enter');
      const stored = (type, text) => rows(
        'SELECT count(*) n FROM cowork_messages WHERE session_id=? AND type=? AND content=?', id, type, text,
      )[0].n;
      await until(() => stored('user', prompt) === 1, 'user message saved');
      const storedMs = await page.evaluate(() => Math.round(performance.now() - window.historyClick));
      const client = await waitMounted(current, title);
      await client.getByText(answer, { exact: false }).first().waitFor();
      await until(() => stored('assistant', answer) === 1 && currentTask(current, title).status === 'completed', 'reply saved');
      assert.equal(stored('user', prompt), 1);
      assert.equal(model.calls.length, before + 1);
      const body = JSON.stringify(model.calls[before].messages);
      assert(body.includes(prompt) && body.includes(last[index]) && !body.includes(last[1 - index]));
      assert.equal(await input().inputValue(), '');
      last[index] = answer;
      const sample = await page.evaluate(() => ({
        ...window.firstSend, confirmedMs: Math.round(performance.now() - window.historyClick),
      }));
      assert(sample.enterMs >= sample.typedMs && sample.confirmedMs >= storedMs);
      if (n === 0) await capture(client, 'first-send');
      return { phaseBeforeEnter: state, ...sample, storedMs };
    });
  }
}

module.exports = { preparePages, verifyPages, verifyFirstSend, selectHistory };
