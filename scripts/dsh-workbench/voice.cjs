'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { until } = require('./desktop.cjs');
const { button, session, waitMounted } = require('./sessions.cjs');

const startLabel = '点击开始语音输入';
const stopLabel = '点击结束语音输入';
const partial = '本地识别';
const finalText = '本地识别完成';
const route = 'POST /api/asr/realtime/sessions';

// Feed a synthetic MediaStream to the actual renderer recorder. No sound is
// routed to the speakers and the test never requests a physical microphone.
async function installSource(page) {
  await page.evaluate(() => {
    const streams = [];
    const media = navigator.mediaDevices;
    const descriptor = Object.getOwnPropertyDescriptor(media, 'getUserMedia');
    Object.defineProperty(media, 'getUserMedia', {
      configurable: true,
      value: async constraints => {
        if (!constraints.audio || constraints.video) throw new Error('Unexpected capture request');
        const context = new AudioContext();
        const sink = context.createMediaStreamDestination();
        const tone = context.createOscillator();
        tone.connect(sink);
        tone.start();
        await context.resume();
        streams.push({ context, tone, stream: sink.stream });
        return sink.stream;
      },
    });
    window.workbenchAudio = {
      released: () => streams.filter(({ stream }) => stream.getTracks().every(t => t.readyState === 'ended')).length,
      async dispose() {
        if (descriptor) Object.defineProperty(media, 'getUserMedia', descriptor);
        else delete media.getUserMedia;
        for (const { context, tone, stream } of streams) {
          tone.stop();
          stream.getTracks().forEach(track => track.stop());
          await context.close();
        }
        delete window.workbenchAudio;
      },
    };
  });
}

function recognize(socket, sentence, partial) {
  socket.send(JSON.stringify({
    type: 'recognition', raw: { result: [{ seg_id: 0, st: { sentence, partial } }] },
  }));
}

async function verifyVoiceInput({ desktop, model, capture, title }) {
  const { page, input } = desktop;
  const calls = model.calls.length;
  const sockets = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/voice', maxPayload: 65536 });
  try {
    await once(server, 'listening');
    const requests = [];
    model.routes.set(route, async req => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const index = requests.push(new URLSearchParams(body).get('langType'));
      return { code: 0, data: {
        requestId: 'wb-voice-' + index, wsUrl: 'ws://127.0.0.1:' + server.address().port + '/voice',
        chunkIntervalMillis: 100, expiresInSeconds: 30, maxSessionSeconds: 30, maxConcurrentSessions: 1,
        usedSecondsToday: 0, remainingSecondsToday: 60, limitSecondsToday: 60,
      } };
    });
    server.on('connection', socket => {
      const row = { frames: 0, pcm: 0, ends: 0, closed: false, wav: false, signal: false };
      sockets.push(row);
      socket.on('error', () => { row.error = true; });
      socket.on('close', () => { row.closed = true; });
      socket.on('message', (bytes, binary) => {
        if (!binary) {
          if (bytes.toString() !== '{"end":"true"}') row.error = true;
          row.ends++;
          recognize(socket, finalText, false);
          return;
        }
        if (row.frames++ === 0) {
          row.wav = bytes.length > 44 && bytes.toString('ascii', 0, 4) === 'RIFF'
            && bytes.toString('ascii', 8, 12) === 'WAVE' && bytes.readUInt16LE(22) === 1
            && bytes.readUInt32LE(24) === 16000 && bytes.readUInt16LE(34) === 16;
          bytes = bytes.subarray(44);
          recognize(socket, partial, true);
        }
        row.pcm += bytes.length;
        if (bytes.some(value => value !== 0)) row.signal = true;
      });
    });

    await installSource(page);
    const read = () => input().evaluate(node => node.value ?? node.innerText);
    const record = async (index, draft) => {
      await input().fill(draft);
      await button(page, startLabel).click();
      await button(page, stopLabel).waitFor();
      await until(() => sockets[index]?.pcm >= 16000, 'half a second of mono PCM');
      await until(async () => await read() === draft + '\n' + partial, 'one partial on the active draft');
      assert(sockets[index].wav && sockets[index].signal);
    };
    const client = await waitMounted(desktop, title);
    const draft = 'WB 原草稿';
    await record(0, draft);
    await capture(client, 'voice-partial');
    await button(page, stopLabel).click();
    await button(page, startLabel).waitFor();
    await until(async () => sockets[0].closed && await read() === draft + '\n' + finalText,
      'final speech replaces the partial exactly once');
    await capture(client, 'voice-final');

    const interrupted = 'WB 切换前';
    await record(1, interrupted);
    await button(page.getByRole('complementary'), '新建任务').first().click();
    await page.getByRole('heading', { name: '我能为你做什么？' }).waitFor();
    await until(() => sockets[1].closed, 'cancel speech on task change');
    assert.equal(await read(), '');
    await input().fill('WB 独立草稿');
    await session(page, title).first().click();
    await waitMounted(desktop, title);
    await until(async () => await read() === interrupted + '\n' + partial, 'restore exactly the interrupted draft');
    assert.deepEqual(requests, ['zh-CHS', 'zh-CHS']);
    assert.deepEqual(sockets.map(s => s.ends), [1, 0]);
    assert(sockets.every(s => s.closed && !s.error));
    const released = await page.evaluate(() => window.workbenchAudio.released());
    assert.equal(released, 2);
    assert.equal(model.calls.length, calls);
    return { source: 'synthetic', recognition: 'loopback', sockets, released, extraCalls: model.calls.length - calls };
  } finally {
    model.routes.delete(route);
    for (const socket of server.clients) socket.terminate();
    server.close();
    await page.evaluate(() => window.workbenchAudio?.dispose()).catch(() => {});
  }
}

module.exports = { verifyVoiceInput };
