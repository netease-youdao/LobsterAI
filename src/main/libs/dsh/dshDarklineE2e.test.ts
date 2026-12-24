import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { DarklineOperation } from '../../../shared/darkline/constants';
import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { DarklineManager } from '../darkline/darklineManager';
import { createDshDarklineToolProvider } from './dshDarklineTool';
import { DshHostManager } from './dshHostManager';

const ROOT_DIR = process.cwd();
const RUNTIME_DIR = path.join(ROOT_DIR, 'vendor', 'dsh-runtime', 'current');
const HOST_BUNDLE_DIR = path.join(ROOT_DIR, 'dsh-bundles', 'lobsterai-host');
const HAS_DSH_RUNTIME = process.platform !== 'win32'
  && fs.existsSync(path.join(RUNTIME_DIR, 'lib', 'bin.js'))
  && fs.existsSync(path.join(HOST_BUNDLE_DIR, 'package.json'));

const tempDirs: string[] = [];
const httpServers: http.Server[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startServer(handler: http.RequestListener): Promise<{ server: http.Server; origin: string }> {
  const server = http.createServer(handler);
  httpServers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind mock LLM server');
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

function sendSse(res: http.ServerResponse, payloads: Array<Record<string, unknown> | '[DONE]'>): void {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', connection: 'close' });
  for (const payload of payloads) {
    res.write(`data: ${payload === '[DONE]' ? '[DONE]' : JSON.stringify(payload)}\n\n`);
  }
  res.end();
}

function toolCall(callId: string, args: Record<string, unknown>): Array<Record<string, unknown> | '[DONE]'> {
  const base = { id: `chatcmpl-${callId}`, object: 'chat.completion.chunk', created: Date.now(), model: 'mock-model' };
  return [
    {
      ...base,
      choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{
        index: 0,
        id: callId,
        type: 'function',
        function: { name: 'darkline_pdf', arguments: JSON.stringify(args) },
      }] }, finish_reason: null }],
    },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } },
    '[DONE]',
  ];
}

function finalText(text: string): Array<Record<string, unknown> | '[DONE]'> {
  const base = { id: `chatcmpl-final-${Date.now()}`, object: 'chat.completion.chunk', created: Date.now(), model: 'mock-model' };
  return [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 15, total_tokens: 135 } },
    '[DONE]',
  ];
}

function writeSamplePdf(filePath: string): void {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    '4 0 obj\n<< /Length 39 >>\nstream\nBT /F1 24 Tf 72 72 Td (Darkline E2E) Tj ET\nendstream\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += object;
  }
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  pdf += `${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\n`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(pdf)}\n%%EOF\n`;
  fs.writeFileSync(filePath, pdf, 'utf8');
}

afterEach(async () => {
  while (httpServers.length > 0) {
    const server = httpServers.pop()!;
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe.skipIf(!HAS_DSH_RUNTIME)('Real DSH Runtime E2E: Darkline host tool', () => {
  test('model calls darkline_pdf and receives real PDF metadata', async () => {
    const root = createTempDir('lobsterai-dsh-darkline-e2e-');
    const userDataDir = path.join(root, 'userData');
    const skillsDir = path.join(root, 'skills');
    const workspaceDir = path.join(root, 'workspace');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    writeSamplePdf(path.join(workspaceDir, 'input.pdf'));

    let llmStep = 0;
    let toolResultText = '';
    const mockLlm = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          tools?: Array<{ function?: { name?: string } }>;
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        toolResultText = (body.messages ?? [])
          .filter(message => message.role === 'tool')
          .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content))
          .join('\n');
        if (llmStep++ === 0) {
          sendSse(res, toolCall('darkline-call-1', { operation: DarklineOperation.Info, filePath: 'input.pdf' }));
        } else {
          sendSse(res, finalText('Darkline returned PDF metadata successfully.'));
        }
      });
    });

    const manager = new DshHostManager({
      userDataDir,
      runtimeDir: RUNTIME_DIR,
      hostBundleDir: HOST_BUNDLE_DIR,
      skillsDir,
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
      bootTimeoutMs: 30_000,
    });
    manager.setApprovalEvaluator(() => ({ kind: 'allow' }));
    const darklineProvider = createDshDarklineToolProvider(new DarklineManager());
    await manager.start();
    try {
      manager.setFallbackBridgeToolHandler(async request => darklineProvider.execute(request.toolName, request.args, {
        agentId: request.agentId,
        sessionId: request.sessionId,
        coworkSessionId: request.coworkSessionId,
        callId: request.callId,
        workspaceDir: request.workspaceDir,
        signal: request.signal,
      }));
      await manager.syncHostTools(darklineProvider.listDescriptors());
      await manager.syncProviders({
        providers: [{
          id: 'mock-openai',
          displayName: 'Mock OpenAI',
          api: 'openai-completions',
          baseURL: `${mockLlm.origin}/v1`,
          apiKey: 'mock-key',
          models: [{ id: 'mock-model', name: 'Mock model', contextWindow: 64_000, maxTokens: 4096 }],
        }],
      });
      const client = manager.getClient();
      const session = await client.createSession({ cwd: workspaceDir, agentPreset: 'lobsterai' });
      await manager.bindSessionContext({
        sessionId: session.sessionId,
        agentId: 'main',
        coworkSessionId: 'cw-darkline-e2e',
        userQuestionsDisabled: true,
        skipTodoUpdates: true,
        executionMode: 'auto',
        permissionPreset: DshPermissionPreset.WorkspaceWrite,
      });
      await client.selectModel({ sessionId: session.sessionId, provider: 'mock-openai', model: 'mock-model' });
      const abortController = new AbortController();
      const timeout = setTimeout(() => abortController.abort(new Error('Darkline DSH E2E timed out')), 30_000);
      try {
        const stream = client.followSession<Record<string, unknown>>(
          { address: { kind: 'session', sessionId: session.sessionId }, assistantStream: true, activate: true },
          abortController.signal,
        );
        await client.promptSession({
          sessionId: session.sessionId,
          requestId: 'darkline-e2e-request',
          content: [{ type: 'text', text: 'Read input.pdf and use darkline_pdf info.' }],
          mode: 'queue',
        });
        for await (const frame of stream) {
          if (frame.type === 'event' && (frame.event as { type?: string } | undefined)?.type === 'turn/end') break;
        }
      } finally {
        clearTimeout(timeout);
        abortController.abort();
      }
      expect(toolResultText).toContain('page_count');
      expect(toolResultText).toContain('1');
      expect(llmStep).toBeGreaterThanOrEqual(2);
    } finally {
      await manager.stop();
    }
  }, 90_000);
});
