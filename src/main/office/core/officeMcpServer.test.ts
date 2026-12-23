import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { afterEach, describe, expect, test } from 'vitest';

import { OfficeEditorId } from '../../../shared/office/core/officeEditor';
import type { OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import { OFFICE_EDITORS } from '../../../shared/office/editors';
import { SlidesEditType } from '../../../shared/office/slides/slidesAgent';
import { resolveOfficeMcpStdioLaunch } from './officeMcpServer';

type EditorToolHandler = (request: { tool: string; args: Record<string, unknown> }) => Promise<OfficeAgentToolResult>;

async function createMockOfficeBridge(secret: string) {
  const handlers = new Map<OfficeEditorId, { editorName: string; handler: EditorToolHandler }>();
  const server = http.createServer((req, res) => {
    if (req.headers['x-mcp-bridge-secret'] !== secret) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const match = /^\/editor\/([^/]+)$/.exec(req.url ?? '');
    const editorId = match?.[1] as OfficeEditorId | undefined;
    const entry = editorId ? handlers.get(editorId) : undefined;
    if (!entry) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { tool?: unknown; args?: Record<string, unknown> };
      if (typeof parsed.tool !== 'string' || !parsed.tool) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Missing ${entry.editorName} tool name` }));
        return;
      }
      void entry.handler({ tool: parsed.tool, args: parsed.args ?? {} }).then(result => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    onEditorTool: (id: OfficeEditorId, editorName: string, handler: EditorToolHandler) => {
      handlers.set(id, { editorName, handler });
    },
    editorCallbackUrl: (id: OfficeEditorId) => `http://127.0.0.1:${port}/editor/${id}`,
    stop: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function expectPrivateOfficeFiles(directory: string, server: string, runtime: string) {
  if (process.platform !== 'win32') {
    expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
    for (const file of [server, runtime]) expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    return;
  }

  // Read the OS security descriptor directly. Node's mode bits do not describe a DACL,
  // and starting a PowerShell process per editor can outlast the test on a cold machine.
  const koffi: typeof import('koffi') = require('koffi');
  const security = koffi.load('advapi32.dll');
  const getSecurity = security.func(
    'int __stdcall GetFileSecurityW(const char16_t *, uint32_t, void *, uint32_t, uint32_t *)',
  );
  const tokenInfo = security.func('int __stdcall GetTokenInformation(intptr_t, int, void *, uint32_t, uint32_t *)');
  const equalSid = security.func('int __stdcall EqualSid(void *, void *)');
  const token = Buffer.alloc(128);
  const size = Buffer.alloc(4);
  expect(tokenInfo(-4, 1, token, token.length, size)).toBeTruthy(); // current process token, TokenUser
  const sidAddress: bigint = koffi.decode(token, 'void *');
  const userSid = token.subarray(Number(sidAddress - koffi.address(token)));

  for (const item of [directory, server, runtime]) {
    const descriptor = Buffer.alloc(1024);
    expect(getSecurity(item, 4, descriptor, descriptor.length, size)).toBeTruthy(); // DACL_SECURITY_INFORMATION
    // MS-DTYP §2.4.6: in a self-relative descriptor the control flags and DACL
    // offset are fixed-width fields, independent of the process pointer size.
    const control = descriptor.readUInt16LE(2);
    expect(control & 0x8004).toBe(0x8004); // SE_SELF_RELATIVE | SE_DACL_PRESENT
    if (item === directory) expect(control & 0x1000).toBeTruthy(); // SE_DACL_PROTECTED
    const offset = descriptor.readUInt32LE(16);
    expect(offset).toBeGreaterThanOrEqual(20);
    const acl = descriptor.subarray(offset, size.readUInt32LE());
    expect(acl.readUInt16LE(4)).toBe(1); // ACL.AceCount
    const ace = acl.subarray(8); // first ACCESS_ALLOWED_ACE after the ACL header
    expect(ace[0]).toBe(0); // ACCESS_ALLOWED_ACE_TYPE
    expect(ace[1] & 0x0f).toBe(item === directory ? 3 : 0); // object and container inheritance
    expect(ace.readUInt32LE(4)).toBe(0x1f01ff); // FILE_ALL_ACCESS
    expect(equalSid(ace.subarray(8), userSid)).toBeTruthy();
  }
}

describe.each(OFFICE_EDITORS.map(editor => [editor.editorName, editor] as const))('%s MCP server', (_name, editor) => {
  const { serverName } = editor.agent;
  const toolNames = editor.agent.tools.map(tool => tool.name);

  test('lists the editor\'s tools and forwards calls through the authenticated bridge', async () => {
    const bridge = await createMockOfficeBridge('secret-for-test');
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    bridge.onEditorTool(editor.id, editor.editorName, async request => {
      calls.push(request);
      return { content: [{ type: 'text', text: `handled ${request.tool}` }] };
    });
    for (const other of OFFICE_EDITORS.filter(other => other.id !== editor.id)) {
      bridge.onEditorTool(other.id, other.editorName, async () => ({ content: [{ type: 'text', text: 'wrong editor' }], isError: true }));
    }
    cleanups.push(() => bridge.stop());

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-office-mcp-'));
    cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
    // A secret left by an earlier build under the old runtime file name is removed.
    const serverDir = path.join(directory, `${serverName}-mcp`);
    await fs.mkdir(serverDir, { recursive: true });
    await fs.writeFile(path.join(serverDir, `${serverName}-mcp-runtime.json`), '{"bridgeSecret":"old"}');
    const runtimePath = path.join(serverDir, 'runtime.json');
    await fs.writeFile(runtimePath, '{"bridgeSecret":"stale"}');
    const launch = resolveOfficeMcpStdioLaunch(directory, editor, {
      electronNodeRuntimePath: process.execPath, bridgeUrl: bridge.editorCallbackUrl(editor.id)!, bridgeSecret: 'secret-for-test',
    });
    expect(launch.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    expect(launch.args).toEqual([path.join(serverDir, `${serverName}-mcp-server.mjs`)]);
    await expectPrivateOfficeFiles(serverDir, launch.args[0], runtimePath);
    await expect(fs.access(path.join(serverDir, `${serverName}-mcp-runtime.json`))).rejects.toThrow();

    const child = spawn(process.execPath, launch.args, { stdio: ['pipe', 'pipe', 'pipe'] });
    cleanups.push(() => { child.kill(); });
    const replies = readline.createInterface({ input: child.stdout });
    const pending = new Map<number, (value: unknown) => void>();
    replies.on('line', line => {
      const message = JSON.parse(line) as { id: number; result: unknown };
      pending.get(message.id)?.(message.result);
    });
    let nextId = 1;
    const rpc = (method: string, params?: unknown) => new Promise<any>(resolve => {
      const id = nextId++;
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

    expect((await rpc('initialize', { protocolVersion: '2025-03-26' })).serverInfo.name).toBe(serverName);
    const { tools } = await rpc('tools/list');
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(toolNames);
    expect(tools[1].inputSchema).toEqual(editor.agent.tools[1].inputSchema);
    const target = `/tmp/a${editor.extension}`;
    if (editor.id === OfficeEditorId.Slides) {
      const validate = new AjvJsonSchemaValidator().getValidator(tools[1].inputSchema);
      const edit = { type: SlidesEditType.SetChartValue, slide: 6, shape: 8, series: 1, point: 1, value: 0.4 };
      const batch = { path: target, edits: [edit] };
      const confirmation = { path: target, reviewId: 'pending', expectedRevision: 7, keepReferences: ['6/8/series/1/point/2/0.39'] };
      expect(validate(batch).valid).toBe(true);
      expect(validate(confirmation).valid).toBe(true);
      expect(validate({ ...confirmation, edits: [edit] }).valid).toBe(true);
      expect(validate({ ...batch, reviewId: 'pending' }).valid).toBe(false);
    }
    const result = await rpc('tools/call', { name: toolNames[0], arguments: { path: target } });
    expect(result).toEqual({ content: [{ type: 'text', text: `handled ${toolNames[0]}` }] });
    expect(calls).toEqual([{ tool: toolNames[0], args: { path: target } }]);
    if (editor.id === OfficeEditorId.Slides) {
      const change = { metricKey: 'actual3', expectedValue: 128, value: 112 };
      const preview = { path: target, review: true, previewMetric: change };
      const linked = { type: SlidesEditType.SetMetric, ...change };
      const commit = { path: target, expectedRevision: 7, edits: [linked] };
      const read = new AjvJsonSchemaValidator().getValidator(tools[0].inputSchema);
      const edit = new AjvJsonSchemaValidator().getValidator(tools[1].inputSchema);
      expect(read(preview).valid).toBe(true);
      expect(read({ ...preview, previewMetric: { metricKey: change.metricKey, value: 112 } }).valid).toBe(false);
      expect(edit(commit).valid).toBe(true);
      expect(edit({ path: target, edits: [linked] }).valid).toBe(false);
      expect(edit({ ...commit, edits: [linked, linked] }).valid).toBe(false);
      expect(edit({ ...commit, edits: [{ ...linked, slide: 3 }] }).valid).toBe(false);
      await rpc('tools/call', { name: toolNames[0], arguments: preview });
      await rpc('tools/call', { name: toolNames[1], arguments: commit });
      expect(calls.slice(1)).toEqual([{ tool: toolNames[0], args: preview }, { tool: toolNames[1], args: commit }]);
    }
    expect((await rpc('tools/call', { name: 'rm_rf', arguments: {} })).isError).toBe(true);
  });

  test('the bridge refuses calls without the secret and serves only registered editors', async () => {
    const bridge = await createMockOfficeBridge('right-secret');
    cleanups.push(() => bridge.stop());
    const post = (secret: string, body: unknown) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const url = new URL(bridge.editorCallbackUrl(editor.id)!);
      const request = http.request({ host: url.hostname, port: Number(url.port), path: url.pathname, method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mcp-bridge-secret': secret } }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
      });
      request.on('error', reject);
      request.end(JSON.stringify(body));
    });
    expect((await post('wrong', { tool: toolNames[0], args: {} })).status).toBe(401);
    expect((await post('right-secret', { tool: toolNames[0], args: {} })).status).toBe(404);
    bridge.onEditorTool(editor.id, editor.editorName, async request => ({ content: [{ type: 'text', text: request.tool }] }));
    const missingTool = await post('right-secret', { args: {} });
    expect(missingTool.status).toBe(400);
    expect(missingTool.body).toContain(`Missing ${editor.editorName} tool name`);
    expect((await post('right-secret', { tool: toolNames[0], args: {} })).status).toBe(200);
  });
});
