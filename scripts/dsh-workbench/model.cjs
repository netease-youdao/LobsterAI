// Deterministic loopback provider for the actual Electron → DSH → provider path.
// Keep prompts in memory. Only aggregate results go into the test report.
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');

const modelId = 'workbench-local';

async function streamText(res, text, reply, send) {
  const split = reply.split ?? 2;
  send(text.slice(0, split));
  await (reply.resume ?? delay(reply.delay ?? 100));
  if (!res.destroyed) send(text.slice(split));
}

async function respondWithEvents(res, request, reply, text, id) {
  const tool = reply.tool;
  const item = tool
    ? { type: 'function_call', id: 'fc_' + id, name: tool, call_id: 'call_' + id, arguments: '' }
    : { type: 'message', id: 'msg_' + id, role: 'assistant', content: [] };
  item.status = 'in_progress';
  const response = {
    id: 'resp_' + id, object: 'response', created_at: Math.floor(Date.now() / 1000),
    model: request.model, status: 'in_progress', output: [], error: null, incomplete_details: null,
  };
  let sequence = 0;
  const emit = (type, data) => {
    const payload = { type, sequence_number: sequence++, ...data };
    res.write('event: ' + type + '\ndata: ' + JSON.stringify(payload) + '\n\n');
  };
  emit('response.created', { response });
  emit('response.in_progress', { response });
  emit('response.output_item.added', { output_index: 0, item });
  const meta = { item_id: item.id, output_index: 0 };
  if (tool) {
    item.arguments = JSON.stringify(reply.args);
    emit('response.function_call_arguments.delta', { ...meta, delta: item.arguments });
    emit('response.function_call_arguments.done', { ...meta, arguments: item.arguments });
  } else {
    const part = { type: 'output_text', text: '', annotations: [], logprobs: [] };
    meta.content_index = 0;
    emit('response.content_part.added', { ...meta, part });
    await streamText(res, text, reply, delta => emit('response.output_text.delta', { ...meta, delta, logprobs: [] }));
    if (res.destroyed) return;
    part.text = text;
    item.content = [part];
    emit('response.output_text.done', { ...meta, text, logprobs: [] });
    emit('response.content_part.done', { ...meta, part });
  }
  item.status = 'completed';
  emit('response.output_item.done', { item, output_index: 0 });
  response.output = [item];
  response.status = 'completed';
  response.usage = { input_tokens: 100, output_tokens: 8, total_tokens: 108,
    input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
  emit('response.completed', { response });
  res.end();
}

async function respond(res, request, reply) {
  const id = randomUUID();
  const base = { id, model: request.model, created: Math.floor(Date.now() / 1000) };
  const usage = { prompt_tokens: 100, completion_tokens: 8, total_tokens: 108 };
  const message = { role: 'assistant', content: reply.text || '工作台测试完成' };
  if (reply.error) {
    res.writeHead(reply.error, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Workbench test provider unavailable' } }));
    return;
  }
  if (!request.stream) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ message, finish_reason: 'stop' }], usage }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  if (request.input) return respondWithEvents(res, request, reply, message.content, id);
  const emit = (delta, finish_reason = null) => {
    const choices = [{ index: 0, delta, finish_reason }];
    const chunk = { ...base, object: 'chat.completion.chunk', choices, ...(finish_reason ? { usage } : {}) };
    res.write('data: ' + JSON.stringify(chunk) + '\n\n');
  };
  emit({ role: message.role, content: '' });
  if (reply.tool) {
    const call = { name: reply.tool, arguments: JSON.stringify(reply.args) };
    emit({ tool_calls: [{ id: 'call_' + id, index: 0, type: 'function', function: call }] });
    emit({}, 'tool_calls');
  } else {
    await streamText(res, message.content, reply, content => emit({ content }));
    if (res.destroyed) return;
    emit({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
}

async function startModel() {
  const calls = [];
  const replies = [];
  const resources = new Map();
  const routes = new Map();
  const streams = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      const key = req.method + ' ' + req.url.split('?')[0];
      const stream = streams.get(key);
      if (stream) return await stream(req, res);
      const route = routes.get(key);
      if (route) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(await route(req)));
      }
      if (req.method === 'GET' && resources.has(req.url)) {
        const body = resources.get(req.url);
        if (Buffer.isBuffer(body)) return res.end(body);
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(body));
      }
      if (req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ data: [{ id: modelId, object: 'model' }] }));
      }
      const endpoint = model.observeRequest ? req.url.replace(/^\/api\/proxy\//, '/') : req.url;
      if (req.method !== 'POST' || !['/v1/chat/completions', '/v1/responses'].includes(endpoint)) {
        res.writeHead(404);
        return res.end();
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString());
      const call = {
        model: data.model,
        messages: data.messages || data.input,
        tools: (data.tools || []).map(t => t.function || t),
        time: Date.now(),
      };
      calls.push(call);
      res.on('close', () => { call.cancelled = !res.writableEnded; });
      const latest = call.messages.findLast(m => m.type === 'function_call_output' || m.role === 'user' || m.role === 'tool');
      const index = replies.findIndex(r =>
        typeof r.match === 'function' ? r.match(call) : JSON.stringify(latest || '').includes(r.match));
      const next = index >= 0 ? replies.splice(index, 1)[0] : {};
      model.observeRequest?.(req, res, data, call);
      await respond(res, data, next);
    } catch (error) {
      res.destroy(error);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const model = {
    url, calls, resources, routes, streams,
    reply(match, options) { replies.push({ ...options, match }); },
    close() { server.close(); server.closeAllConnections(); },
  };
  return model;
}

module.exports = { startModel, modelId };
