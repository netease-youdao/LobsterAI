const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite = require('better-sqlite3');
const { until } = require('./desktop.cjs');
const { button, currentTask, waitMounted } = require('./sessions.cjs');

const modelId = 'wb-test-image';
const modelName = 'WB 图片模型';
const user = { userId: 5678, nickname: 'WB Local', subscriptionStatus: 'active' };
const image = { enabled: true, modelId, modelName, maxOutputsPerTurn: 1, params: { size: '1024x1024', n: 1 } };
const fixture = fs.readFileSync(path.join(__dirname, '../../build/icons/png/256x256.png'));

// PCM mono silence exercises Chromium decoding without recording or playing user audio.
function silentAudio(seconds) {
  const rate = 8000;
  const size = rate * seconds * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF');
  wav.writeUInt32LE(size + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  return wav.toString('base64');
}

function prepareMedia(profile, model) {
  assert.equal(new URL(model.url).hostname, '127.0.0.1');
  const db = sqlite(profile.dbPath);
  try {
    const set = db.prepare('INSERT INTO kv VALUES (?,?,?)');
    set.run('auth_tokens', JSON.stringify({ accessToken: 'wb-local', refreshToken: 'wb-local' }), Date.now());
    set.run('auth_user', JSON.stringify(user), Date.now());
  } finally {
    db.close();
  }
  const get = (url, data) => model.routes.set('GET ' + url, () => ({ code: 0, data }));
  get('/api/user/profile', user);
  const quota = { subscriptionStatus: 'active', monthlyCreditsLimit: 900, monthlyCreditsUsed: 0, mediaGenerationEntitled: true };
  get('/api/user/quota', quota);
  get('/api/media/default-policy', {
    schemaVersion: 1, policyVersion: 'wb-1', ttlSeconds: 300, eligible: true, defaults: { image },
  });
  get('/api/media/images/models', [
    { modelId, modelName, enabled: true, pricing: { billingUnit: 'per_image', costYuan: 0.23 } },
  ]);
  get('/api/media/videos/models', []);
  model.speech = [];
  model.streams.set('POST /api/desktop-tools/tts', async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { text, requestId } = JSON.parse(Buffer.concat(chunks).toString());
    const request = { text, requestId, cancelled: false };
    const index = model.speech.push(request);
    res.on('close', () => { request.cancelled = !res.writableEnded; });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const audio = { index: 0, total: 1, mimeType: 'audio/wav', audioBase64: silentAudio(index === 1 ? 10 : 1) };
    res.write('event: audio\ndata: ' + JSON.stringify(audio) + '\n\n');
    if (index > 1) res.end('event: done\ndata: {}\n\n');
  });
  model.generated = [];
  const ledger = { receipts: [], queries: [], unavailable: true };
  model.imageLedger = ledger;
  model.routes.set('POST /api/media/images/generate', async req => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const index = model.generated.push(body);
    const traceId = body.usageContext?.turnId;
    ledger.receipts.push({ traceId, task: String(index), key: req.headers['idempotency-key'] });
    quota.monthlyCreditsUsed += 23;
    // BYOK text has no plan charge. Only the generated assets belong on
    // this bill. Withhold the first statement until the user asks to retry.
    if (traceId) model.routes.set('GET /api/usage/llm-traces/' + traceId, request => {
      const query = new URL(request.url, model.url).searchParams;
      const ids = query.get('mediaTaskIds')?.split(',') || [];
      ledger.queries.push({ traceId, ids, unavailable: ledger.unavailable });
      if (ledger.unavailable) return { code: 503, message: 'Statement temporarily unavailable' };
      const tasks = ledger.receipts.filter(row => row.traceId === traceId && ids.includes(row.task));
      const creditsUsed = tasks.length * 23;
      return { code: 0, data: {
        traceId, billingScope: 'personal', requestCount: 0, failedRequestCount: 0, creditsUsed, models: [],
        modelUsage: [{ type: 'image', model: modelId, count: tasks.length, creditsUsed }],
      } };
    });
    const asset = '/wb-' + index + '.png';
    model.resources.set(asset, fixture);
    return { code: 0, data: { taskId: String(index), status: 'succeeded', model: modelId, resultUrls: [model.url + asset] } };
  });
}

async function verifyMedia({ desktop, model, step, profile, capture }) {
  const { page, send, native } = desktop;
  await until(() => page.evaluate(async () => {
    const result = await window.electron.media.getPreferences('personal:5678');
    return result.state?.selection.imageDefault?.modelId === 'wb-test-image';
  }), 'local image entitlement');
  const title = 'WB 生成两张测试图片';
  const task = () => currentTask(desktop, title);
  const attempt = (name) => model.reply('', {
    tool: 'lobsterai_image_generate', args: { action: 'generate', model: modelId, prompt: name, n: 1 },
  });
  const start = async (message, cancel) => {
    const offset = model.calls.length;
    const before = model.generated.length;
    attempt('首张');
    attempt('追加');
    if (cancel) attempt('取消后重试');
    model.reply('', { text: cancel ? 'WB 已取消追加' : 'WB 已确认追加' });
    await send(message);
    await until(() => model.calls.length >= offset + 2 || task()?.status === 'error', 'first image');
    assert(model.calls[offset].tools.some(tool => tool.name === 'lobsterai_image_generate'));
    assert.match(model.calls[offset + 1].messages.at(-1).output, /Status: succeeded[\s\S]*generated-image-.+\.png/);
    await page.getByText('继续生成图片？', { exact: true }).first().waitFor();
    assert.equal(model.generated.length, before + 1);
    await page.getByText(/23 积分\/张/).first().waitFor();
    await capture(page, cancel ? 'decline' : 'approve');
    await button(page, cancel ? '取消' : '确认生成').last().click();
    await until(() => task()?.status === 'completed', 'image completion');
    await waitMounted(desktop, title);
    assert.equal(model.generated.length, before + (cancel ? 1 : 2));
    assert.equal(model.calls.length, offset + (cancel ? 4 : 3));
    if (cancel) {
      const outputs = model.calls.slice(offset + 2).map(call => call.messages.at(-1).output);
      assert(outputs.every(value => value.includes('已取消') || value.includes('cancelled')));
    }
    assert(model.generated.every(request => request.model === modelId && request.params.n === 1));
    const files = fs.readdirSync(profile.cwd, { recursive: true }).filter(name => name.endsWith('.png'));
    assert.equal(files.length, model.generated.length);
    for (const file of files) assert(fs.readFileSync(path.join(profile.cwd, file)).equals(fixture));
    const count = cancel ? 1 : 2;
    const charge = count * 23;
    const data = () => JSON.parse(desktop.rows(
      "SELECT metadata FROM cowork_messages WHERE session_id=? AND type='user' AND content=?",
      task().id, message,
    )[0].metadata);
    const traceId = data().llmTrace.traceId;
    const ledger = model.imageLedger;
    const tasks = ledger.receipts.slice(before).map(row => row.task);
    assert.equal(tasks.length, count);
    assert(ledger.receipts.every(row => row.key));
    assert.equal(new Set(ledger.receipts.map(row => row.key)).size, ledger.receipts.length);
    for (const request of model.generated.slice(before)) {
      assert.deepEqual(request.usageContext, { sessionId: task().id, turnId: traceId, userMessage: message });
    }
    const client = native();
    const chip = client.locator('.lob-credits-chip').last();
    if (cancel) {
      await client.locator('.lob-credits-chip[data-failed]').waitFor();
      assert(ledger.queries.some(row => row.unavailable && row.traceId === traceId));
      await capture(client, 'statement-unavailable');
      ledger.unavailable = false;
      await chip.click();
    }
    const usage = await until(() => {
      const row = data().turnUsage;
      return row?.status === 'settled' && row;
    }, 'media statement settled');
    const queries = ledger.queries.filter(row => !row.unavailable && row.traceId === traceId);
    assert(queries.length);
    for (const query of queries) assert.deepEqual(query.ids, tasks);
    assert.deepEqual(data().turnMediaTaskIds, tasks);
    assert.equal(usage.traceId, traceId);
    assert.equal(usage.requestCount, 0);
    assert.equal(usage.creditsUsed, charge);
    assert.equal(usage.modelUsage.length, 1);
    assert.equal(usage.modelUsage[0].type, 'image');
    assert.equal(usage.modelUsage[0].count, count);
    assert.equal(usage.modelUsage[0].creditsUsed, charge);
    await until(async () => await chip.innerText() === charge + ' 积分', 'matching image charge on the turn');
    if (await chip.getAttribute('aria-expanded') !== 'true') await chip.click();
    const card = client.locator('[data-lob-credits-popover]');
    await card.waitFor();
    assert.equal(await card.locator('.lob-credits-total-val').innerText(), charge.toFixed(2));
    assert.equal(await card.locator('.lob-credits-model .lob-credits-num').first().getAttribute('title'), String(charge));
    await capture(client, cancel ? 'cancelled' : 'completed');
    await client.keyboard.press('Escape');
    await card.waitFor({ state: 'hidden' });
    assert.equal(model.calls.length, offset + (cancel ? 4 : 3));
    assert.equal(model.generated.length, before + count);
    const balance = await page.evaluate(async () => (await window.electron.auth.getQuota()).quota);
    assert.equal(balance.creditsUsed, cancel ? 23 : 69);
    assert.equal(balance.creditsRemaining, cancel ? 877 : 831);
    return { generated: count, files: files.length, credits: charge, balance: balance.creditsRemaining,
      retriedStatement: cancel, requests: queries.length };
  };
  await step('A3/A4 · 本地图片交付、拒绝追加、账单失败后刷新', () => start(title, true));
  await step('A3/A4 · 新一轮明确同意追加图片、核对文件、用量明细和余额', () => start('再次生成两张测试图片', false));
  await step('A3 · 朗读最终答复、播放中停止、重新播放及自然结束', async () => {
    const client = await waitMounted(desktop, title);
    const calls = model.calls.length;
    const files = model.generated.length;
    const speak = button(client, '朗读').last();
    const stop = button(client, '停止朗读');
    await speak.click();
    await stop.waitFor();
    assert.equal(model.speech.length, 1);
    assert.equal(model.speech[0].text, 'WB 已确认追加');
    await capture(client, 'speech-playing');
    await stop.click();
    await until(() => model.speech[0].cancelled, 'speech stream cancelled');
    await speak.click();
    await stop.waitFor();
    await stop.waitFor({ state: 'hidden' });
    assert.equal(model.speech.length, 2);
    assert.notEqual(model.speech[0].requestId, model.speech[1].requestId);
    assert.equal(model.speech[1].text, model.speech[0].text);
    assert.equal(model.speech[1].cancelled, false);
    assert.equal(model.calls.length, calls);
    assert.equal(model.generated.length, files);
    return { requests: model.speech.length, cancelled: 1, completed: 1 };
  });
  await step('A1 · 语音输入分段修订、结束及切换任务时取消', () =>
    require('./voice.cjs').verifyVoiceInput({ desktop, model, capture, title }));
}

module.exports = { prepareMedia, verifyMedia };
