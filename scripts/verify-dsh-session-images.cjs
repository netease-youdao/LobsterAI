'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');

const provider = 'attachment-test';
const textModel = 'text-only';
const visionModel = 'vision';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function verifySessionImages(host, sessionId) {
  const client = host.getClient();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const response = { id: 'image-test', object: 'chat.completion.chunk', model: body.model };
    for (const choice of [
      { index: 0, delta: { role: 'assistant', content: 'Received.' }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: 'stop' },
    ]) {
      res.write(`data: ${JSON.stringify({ ...response, choices: [choice] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await host.syncProviders({ providers: [{
      id: provider, displayName: 'Attachment test', api: 'openai-completions',
      baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test',
      models: [textModel, visionModel].map(id => ({
        id, name: id, contextWindow: 128000, maxTokens: 4096,
        input: id === visionModel ? ['text', 'image'] : ['text'],
      })),
    }] });

    const rounds = [
      { model: textModel, attach: true, counts: [0] },
      { model: visionModel, attach: false, counts: [1, 0] },
      { model: visionModel, attach: true, counts: [1, 0, 1] },
      { model: textModel, attach: false, counts: [0, 0, 0, 0] },
      { model: visionModel, attach: false, counts: [1, 0, 1, 0, 0] },
    ];
    const imDeliveryInstruction = 'Weixin test: return attachments using MEDIA:./relative/path.';
    for (const [index, { model, attach, counts }] of rounds.entries()) {
      if (index === 1) await host.bindSessionContext({ sessionId, imDeliveryInstruction });
      await client.selectModel({ sessionId, provider, model });
      const marker = `Image test turn ${index + 1}`;
      const content = [{ type: 'text', text: marker }];
      if (attach) {
        const { receiptId } = await client.uploadSessionImage({ sessionId, bytes: png, mediaType: 'image/png', name: 'card.png' });
        content.push({ type: 'file', receiptId });
      }
      await client.promptSession({ sessionId, mode: 'queue', requestId: randomUUID(), content });
      const result = await client.call('session/wait', { request: { sessionId, timeoutMs: 15000 } });
      assert.equal(result.reason, 'idle', marker);
      const request = requests.findLast(body => body.model === model && JSON.stringify(body.messages).includes(marker));
      assert(request, `Provider did not receive ${marker}`);
      if (index <= 1) {
        assert.equal(JSON.stringify(request.messages).includes(imDeliveryInstruction), index === 1,
          'Weixin delivery instructions must reach the provider on a resumed turn');
      }
      const turns = request.messages.filter(msg => msg.role === 'user' && JSON.stringify(msg.content).includes('Image test turn '));
      assert.deepEqual(turns.map(msg => Array.isArray(msg.content)
        ? msg.content.filter(part => part.type === 'image_url').length : 0), counts, marker);
      if (model === textModel) assert.match(JSON.stringify(turns[0].content), /Normalized copy \(read-only/);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

module.exports = { verifySessionImages };
