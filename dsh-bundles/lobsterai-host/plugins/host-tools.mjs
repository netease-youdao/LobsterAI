/**
 * @lobsterai/dsh-bundle — Native Host Tools Plugin
 *
 * Registers LobsterAI's native host capabilities directly onto DSH's
 * `ctx.tools` registry (`defineTool`):
 * - Built-in Memory tools (`lobster_memory_search`, `lobster_memory_get`, `lobster_memory_save`)
 * - Dynamically synced host tools from Electron main via `/api/lobsterai/ops`
 *   (`syncHostTools`): Office (Word/Excel/PPT), In-App Browser, Browser
 *   Credentials, Computer Use, Media Generation, and Decision tools.
 *
 * Every execution forwards to Electron main's authenticated local callback
 * bridge with the DSH `AbortSignal` so user cancellation aborts host work.
 */

import { randomUUID } from 'node:crypto';
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import { defineTool } from '@deepseek-ai/dsh-tools';

import { DELIVER_FILE_TOOL } from './delivery-witness-helpers.mjs';
import {
  assertScheduleToolAllowedForCaller,
  isScheduleTool,
  SCHEDULE_DELIVERY_TARGET_ENUM,
  SCHEDULE_TOOL_NAME,
} from './host-tools-helpers.mjs';
import { desktopScheduleTools } from './schedule-tools.mjs';
import {
  callLobsterBridge,
  getHostState,
  resolveSessionContext,
  resolveSessionId,
  resolveSessionWorkspaceDir,
} from './shared-state.mjs';

export const name = 'lobster-host-tools';
export const inject = ['tools'];

// Aborting fetch alone loses the completion witness while the Electron
// provider may still be writing. Cancel its invocation, keep reading the reply.
async function executeOnDesktop(state, payload, signal) {
  signal.throwIfAborted();
  const invocation = randomUUID();
  const cancel = () => {
    void callLobsterBridge(state, '/dsh-bridge/tool-cancel', { invocation }, AbortSignal.timeout(3000))
      .catch(() => { /* The original invocation remains authoritative. */ });
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await callLobsterBridge(state, '/dsh-bridge/tool-execute', { ...payload, invocation });
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

const MEMORY_TOOL_NAMES = new Set([
  'lobster_memory_search',
  'lobster_memory_get',
  'lobster_memory_save',
]);

/**
 * Convert an arbitrary JSON Schema (e.g. from MCP or host tool specs) into
 * DSH `defineTool`'s strict Value Schema DSL (which requires `additionalProperties`
 * on every object node and per-property `required: true`).
 */
function toDshValueSchema(raw) {
  if (!raw || typeof raw !== 'object') return { type: 'json' };
  const desc = typeof raw.description === 'string' ? { description: raw.description } : {};
  const t = raw.type;
  if (!t && Array.isArray(raw.oneOf) && raw.oneOf.length >= 2) {
    return {
      oneOf: raw.oneOf.map((branch) => toDshValueSchema(branch)),
      ...desc,
    };
  }
  if (t === 'string' || t === 'number' || t === 'integer' || t === 'boolean' || t === 'null') {
    const out = { type: t, ...desc };
    if (Array.isArray(raw.enum) && raw.enum.length > 0) out.enum = raw.enum;
    if (Object.hasOwn(raw, 'const')) out.const = raw.const;
    return out;
  }
  if (t === 'array') {
    return {
      type: 'array',
      ...desc,
      ...(raw.items ? { items: toDshValueSchema(raw.items) } : {}),
    };
  }
  if (t === 'object') {
    const requiredSet = new Set(Array.isArray(raw.required) ? raw.required : []);
    const properties = {};
    if (raw.properties && typeof raw.properties === 'object') {
      for (const [k, v] of Object.entries(raw.properties)) {
        const compiled = toDshValueSchema(v);
        if (requiredSet.has(k)) compiled.required = true;
        properties[k] = compiled;
      }
    }
    return {
      type: 'object',
      ...desc,
      additionalProperties: typeof raw.additionalProperties === 'boolean' ? raw.additionalProperties : true,
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    };
  }
  return { type: 'json', ...desc };
}

function toDshParameterMap(jsonSchema) {
  if (!jsonSchema || typeof jsonSchema !== 'object' || !jsonSchema.properties) {
    return {};
  }
  const requiredSet = new Set(Array.isArray(jsonSchema.required) ? jsonSchema.required : []);
  const map = {};
  for (const [key, propSchema] of Object.entries(jsonSchema.properties)) {
    const compiled = toDshValueSchema(propSchema);
    if (requiredSet.has(key)) compiled.required = true;
    map[key] = compiled;
  }
  return map;
}

const ALLOWED_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function renderHostToolOutput(_args, value) {
  if (Array.isArray(value?.content)) {
    const textBlocks = value.content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => ({ type: 'text', text: block.text }));
    if (textBlocks.length > 0 && textBlocks.length === value.content.length) {
      return textBlocks;
    }
    if (value.content.some(block => block?.type === 'image')) {
      const parts = value.content.map((block) => {
        if (block?.type === 'text' && typeof block.text === 'string') return block.text;
        if (block?.type === 'image') {
          const mediaType = typeof block.mimeType === 'string' ? block.mimeType : 'unknown media type';
          return `[image captured: ${mediaType}]`;
        }
        return JSON.stringify(block ?? null);
      });
      return [{ type: 'text', text: parts.join('\n') }];
    }
  }
  const text = typeof value === 'string' ? value
    : typeof value?.text === 'string' ? value.text : JSON.stringify(value ?? null);
  return [{ type: 'text', text }];
}

async function prepareHostToolImageProjection(ctx, exec, content) {
  const imageIndexes = [];
  const decoded = [];
  for (let i = 0; i < content.length; i += 1) {
    const block = content[i];
    if (!block || typeof block !== 'object' || block.type !== 'image') continue;
    imageIndexes.push(i);
    if (typeof block.mimeType !== 'string' || !ALLOWED_IMAGE_MEDIA_TYPES.has(block.mimeType) || typeof block.data !== 'string' || !block.data) {
      return null;
    }
    decoded.push({ data: Buffer.from(block.data, 'base64'), mediaType: block.mimeType });
  }
  if (decoded.length === 0) return null;

  const attachments = ctx.get?.('attachments');
  if (!attachments || typeof attachments.saveImages !== 'function') return null;

  const routed = exec.agent?.session?.requestHeader?.()?.config;
  const provider = routed?.provider ?? exec.agent?.options?.provider;
  const model = routed?.model ?? exec.agent?.options?.model;
  const llm = ctx.get?.('llm');
  if (provider && model && llm && typeof llm.resolveModelInfo === 'function') {
    try {
      const info = await llm.resolveModelInfo(provider, model, exec.signal);
      if (!Array.isArray(info?.inputModalities) || !info.inputModalities.includes('image')) {
        return content.map((block) => {
          if (block?.type === 'text' && typeof block.text === 'string') return { type: 'text', text: block.text };
          if (block?.type === 'image') {
            return { type: 'text', text: `[image unavailable: model "${model}" does not accept image input]` };
          }
          return { type: 'text', text: JSON.stringify(block ?? null) };
        });
      }
    } catch {
      return null;
    }
  }

  try {
    const refs = await attachments.saveImages(decoded);
    const refByIndex = new Map(imageIndexes.map((idx, offset) => [idx, refs[offset]]));
    const projected = [];
    for (let i = 0; i < content.length; i += 1) {
      const block = content[i];
      if (block?.type === 'text' && typeof block.text === 'string') {
        projected.push({ type: 'text', text: block.text });
      } else if (block?.type === 'image' && refByIndex.has(i)) {
        projected.push({ type: 'image', attachment: refByIndex.get(i) });
      }
    }
    return projected.length > 0 ? projected : null;
  } catch {
    return null;
  }
}

const BUILTIN_HOST_TOOL_SPECS = [
  {
    name: 'lobster_memory_search',
    description: '检索当前智能体的长期记忆（MEMORY.md/USER.md）、每日笔记与全局偏好（按项目隔离）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词。' },
        limit: { type: 'integer', description: '最多返回条数（默认 8）。' },
      },
      required: ['query'],
    },
    isConcurrencySafe: true,
  },
  {
    name: 'lobster_memory_get',
    description: '按相对路径读取当前智能体记忆工作区文件（如 MEMORY.md、memory/YYYY-MM-DD.md；读项目文件用 `read`）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '记忆工作区相对路径（勿传项目绝对路径）。' },
        startLine: { type: 'integer', description: '起始行号（从 1 开始）。' },
        endLine: { type: 'integer', description: '结束行号（含）。' },
      },
      required: ['path'],
    },
    isConcurrencySafe: true,
  },
  {
    name: 'lobster_memory_save',
    description: '保存长期记忆到 MEMORY.md 或每日笔记（memory/YYYY-MM-DD.md）。跨目录规矩/偏好默认 scope="global"，单仓库约定用 scope="project"。',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '简洁明确的规矩或事实。' },
        target: {
          type: 'string',
          enum: ['memory', 'daily'],
          description: 'memory 写入长期记忆，daily 追加当日日志。',
        },
        scope: {
          type: 'string',
          enum: ['global', 'project'],
          description: 'global 跨目录生效（默认）；project 仅当前仓库生效。',
        },
        date: { type: 'string', description: 'daily 日期（YYYY-MM-DD）。' },
      },
      required: ['content'],
    },
    isConcurrencySafe: false,
  },
  {
    name: SCHEDULE_TOOL_NAME,
    description: 'Manage tasks with explicit delivery or timing edits. Prefer schedule_list/view/create and schedule_edit(update_prompt). Do not repeat unchanged failed calls.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'update', 'toggle', 'delete'],
        },
        taskId: { type: 'string', description: 'Required for update/toggle/delete.' },
        name: { type: 'string', description: 'Task name (create).' },
        prompt: { type: 'string', description: 'Task instruction (create).' },
        deliveryTarget: {
          type: 'string',
          enum: [...SCHEDULE_DELIVERY_TARGET_ENUM],
          description: 'IM create defaults to current_chat; pass desktop for desktop-only. Omit on update to keep.',
        },
        popoGroup: { type: 'string', description: 'POPO group: current in-group, or known group ID in DM.' },
        popoAtUids: { type: 'array', items: { type: 'string' }, description: 'Explicit POPO account/AppIDs to @mention.' },
        scheduleKind: {
          type: 'string',
          enum: ['cron', 'every', 'at'],
        },
        cronExpr: { type: 'string', description: '5-field cron (e.g. "0 9 * * *").' },
        tz: { type: 'string', description: 'IANA timezone (e.g. "Asia/Shanghai").' },
        everyMinutes: { type: 'number', description: 'Interval minutes (>=1).' },
        at: { type: 'string', description: 'Future ISO timestamp with timezone.' },
        enabled: { type: 'boolean', description: 'Default true.' },
      },
      required: ['action'],
    },
    isConcurrencySafe: false,
  },
];

function createBridgeTool(ctx, state, spec) {
  const toolName = String(spec.name || '').trim();
  if (!toolName || toolName === 'run_code') {
    throw new Error(`lobster-host-tools: invalid tool name "${toolName}"`);
  }
  /** @type {WeakMap<object, unknown[]>} */
  const imageProjections = new WeakMap();
  return defineTool({
    name: toolName,
    description: String(spec.description || `LobsterAI host tool: ${toolName}`),
    parameters: toDshParameterMap(spec.inputSchema),
    output: {
      schema: { type: 'json' },
      render: renderHostToolOutput,
      presentationMeta: (_args, value) => Array.isArray(value?.content)
        ? { lobsterToolResult: { details: value.details ?? null, isError: value.isError === true } }
        : null,
    },
    projectContent(exec) {
      return imageProjections.get(exec);
    },
    ...(typeof spec.timeoutMs === 'number' && spec.timeoutMs > 0 ? { timeoutMs: spec.timeoutMs } : {}),
    ...(spec.deferLoading === true ? { deferLoading: true } : {}),
    ...(spec.isConcurrencySafe === true ? { isConcurrencySafe: () => true } : {}),
    async execute(args, exec) {
      if (exec.host !== undefined && toolName === DELIVER_FILE_TOOL) {
        throw new Error('lobster_deliver_file only operates on files on this desktop machine.');
      }
      const sessionId = resolveSessionId(exec);
      const bound = resolveSessionContext(ctx, state, sessionId);
      if (isScheduleTool(toolName)) {
        assertScheduleToolAllowedForCaller(exec.agent, delegationDepthOf, toolName, args,
          bound?.permissionPreset ?? state.defaultPermissionPreset);
      }
      const workspaceDir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, exec.agent);
      if (MEMORY_TOOL_NAMES.has(toolName)) {
        const memoryEnabled = typeof bound?.memoryEnabled === 'boolean'
          ? bound.memoryEnabled
          : state.memoryEnabled !== false;
        if (!memoryEnabled) {
          if (toolName === 'lobster_memory_search') {
            return {
              query: typeof args?.query === 'string' ? args.query : '',
              hits: [],
              disabled: true,
              text: 'Memory is currently disabled in settings.',
            };
          }
          if (toolName === 'lobster_memory_get') {
            return {
              path: typeof args?.path === 'string' ? args.path : 'MEMORY.md',
              text: '',
              disabled: true,
            };
          }
          return {
            ok: false,
            disabled: true,
            text: 'Memory is currently disabled in settings; nothing was saved.',
          };
        }
      }
      const result = await executeOnDesktop(
        state,
        {
          toolName,
          ...(Array.isArray(bound?.remoteAllowedAgentIds) ? { remoteRequestId: bound.remoteRequestId } : {}),
          args,
          callId: exec.callId,
          sessionId,
          agentId: bound?.agentId ?? 'main',
          coworkSessionId: bound?.coworkSessionId,
          ...(workspaceDir ? { workspaceDir } : {}),
        },
        exec.signal,
      );
      if (!result.available) {
        throw new Error(
          `Host tool "${toolName}" requires a live LobsterAI desktop bridge (${result.error})`,
        );
      }
      if (!result.ok) {
        throw new Error(result.error || `Host tool "${toolName}" failed`);
      }
      const data = result.data ?? { ok: true };
      if (Array.isArray(data?.content) && data.content.some(block => block?.type === 'image')) {
        const projected = await prepareHostToolImageProjection(ctx, exec, data.content);
        if (projected) {
          imageProjections.set(exec, projected);
        }
      }
      return data;
    },
  });
}

export function apply(ctx) {
  const state = getHostState(ctx);
  ctx.on('tools/execute', async (exec, next) => {
    const started = Date.now();
    const fields = { session: exec.agent?.id, name: exec.name, call: exec.callId, host: process.pid };
    const cancel = () => ctx.logger.info('[DesktopTool] cancel', fields, Date.now() - started);
    exec.signal.addEventListener('abort', cancel, { once: true });
    try {
      ctx.logger.debug('[DesktopTool] dispatch', fields);
      return await next();
    } finally {
      exec.signal.removeEventListener('abort', cancel);
      if (exec.signal.aborted || Date.now() - started >= 5000) ctx.logger.info('[DesktopTool] settled', fields, Date.now() - started);
    }
  });
  /** @type {Map<string, () => void>} */
  const builtinDisposers = new Map();
  /** @type {Map<string, () => void>} */
  const dynamicDisposers = new Map();

  // Register built-in memory & scheduler host tools immediately.
  for (const spec of BUILTIN_HOST_TOOL_SPECS) {
    const disposer = ctx.tools.register(createBridgeTool(ctx, state, spec));
    builtinDisposers.set(spec.name, disposer);
  }
  const schedule = BUILTIN_HOST_TOOL_SPECS.find(spec => spec.name === SCHEDULE_TOOL_NAME);
  for (const tool of desktopScheduleTools(schedule.inputSchema, spec => createBridgeTool(ctx, state, spec))) {
    builtinDisposers.set(tool.name, ctx.tools.register(tool));
  }

  state.syncHostTools = async (payload) => {
    const body = payload && typeof payload === 'object' ? payload : {};
    const specs = Array.isArray(body.tools) ? body.tools : [];

    // Unregister previous dynamic host tools cleanly.
    for (const dispose of dynamicDisposers.values()) {
      try {
        dispose();
      } catch {
        // ignore disposal errors during hot swap
      }
    }
    dynamicDisposers.clear();

    const registered = [];
    const skipped = [];
    for (const spec of specs) {
      if (!spec || typeof spec !== 'object' || typeof spec.name !== 'string') continue;
      const toolName = spec.name.trim();
      if (!toolName || builtinDisposers.has(toolName) || dynamicDisposers.has(toolName)) {
        skipped.push(toolName);
        continue;
      }
      try {
        const dispose = ctx.tools.register(createBridgeTool(ctx, state, spec));
        dynamicDisposers.set(toolName, dispose);
        registered.push(toolName);
      } catch (error) {
        ctx.logger.warn(
          `[LobsterAI:HostTools] skipped tool "${toolName}": ${error instanceof Error ? error.message : String(error)}`,
        );
        skipped.push(toolName);
      }
    }

    return {
      builtinTools: [...builtinDisposers.keys()],
      dynamicTools: registered,
      skipped,
    };
  };

  ctx.effect(() => () => {
    for (const dispose of dynamicDisposers.values()) {
      try {
        dispose();
      } catch {}
    }
    dynamicDisposers.clear();
    for (const dispose of builtinDisposers.values()) {
      try {
        dispose();
      } catch {}
    }
    builtinDisposers.clear();
    state.syncHostTools = null;
    state.pluginsReady.hostTools = false;
  }, 'lobster-host-tools cleanup');

  state.pluginsReady.hostTools = true;
}
