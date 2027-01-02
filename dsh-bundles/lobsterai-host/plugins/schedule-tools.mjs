import { apply as registerNativeScheduleTools } from '@deepseek-ai/dsh-tool-schedule';

import { SCHEDULE_DELIVERY_TARGET_ENUM, SCHEDULE_TOOL_NAMES } from './host-tools-helpers.mjs';

const UPDATE_PROMPT = 'update_prompt';

const SCHEDULE_TIMING_AND_DELIVERY_PROPERTIES = Object.freeze({
  scheduleKind: {
    type: 'string',
    enum: ['cron', 'every', 'at'],
  },
  cronExpr: { type: 'string', description: '5-field cron, e.g. "0 9 * * *".' },
  tz: { type: 'string', description: 'IANA timezone.' },
  everyMinutes: { type: 'number', description: 'Minutes (>=1).' },
  at: { type: 'string', description: 'Future ISO time with tz.' },
  deliveryTarget: {
    type: 'string',
    enum: [...SCHEDULE_DELIVERY_TARGET_ENUM],
    description: 'current_chat or desktop.',
  },
  popoGroup: { type: 'string', description: 'POPO group: "current" or ID.' },
  popoAtUids: {
    type: 'array',
    items: { type: 'string' },
    description: 'POPO @mention IDs.',
  },
});

// The upstream plugin exports a Cordis registrar, not individual definitions.
// Capture its registrations in a private scope. Providing a global ctx.schedule
// would also activate the preset tools with Host-wide (unscoped) reads.
export function desktopScheduleTools(bridgeTool) {
  const tools = new Map();
  registerNativeScheduleTools({
    inject(dependencies, register) {
      if (dependencies.length !== 1 || dependencies[0] !== 'schedule') {
        throw new Error('Unexpected DSH schedule tool dependencies');
      }
      register({
        // Used only to describe upstream Session targets, omitted on desktop.
        schedule: { deliveryLimits: () => ({ newSessionIntervalSeconds: 60 }) },
        tools: { register: tool => tools.set(tool.name, tool) },
      });
    },
  });
  return Object.values(SCHEDULE_TOOL_NAMES).map(name => {
    const native = tools.get(name);
    if (!native) throw new Error(`Missing DSH tool: ${name}`);
    const spec = desktopSpec(native);
    const bridge = bridgeTool(spec);
    // Keep the native guidance, concurrency policy and JSON renderer.
    // Execution always carries the real caller to Electron for account checks.
    return {
      ...native,
      description: spec.description,
      parameters: spec.inputSchema === native.parameters ? native.parameters : bridge.parameters,
      execute: bridge.execute,
      output: { schema: bridge.output.schema, render: native.output.render },
      presentCall(args) {
        if (name === SCHEDULE_TOOL_NAMES.Create) {
          return typeof args?.title === 'string'
            ? { card: 'generic', title: 'Create scheduled task', kind: 'other', rawInput: args.title }
            : undefined;
        }
        if (name === SCHEDULE_TOOL_NAMES.Edit) {
          if (typeof args?.id === 'string'
            && (args.action === UPDATE_PROMPT || args.action === 'update' || args.action === 'delete')) {
            return {
              card: 'generic',
              title: args.action === 'delete' ? 'Delete scheduled task' : 'Edit scheduled task',
              kind: 'other',
              rawInput: args.id,
            };
          }
          return undefined;
        }
        return native.presentCall(args);
      },
    };
  });
}

function desktopSpec({ name, description, parameters }) {
  const { id, title, prompt, active, action, expectedUpdatedAt } = parameters.properties;
  const compactTitle = { ...title, description: 'Concise task name.' };
  if (name === SCHEDULE_TOOL_NAMES.List) {
    return {
      name,
      inputSchema: parameters,
      description: description + ' For "this task", use currentTaskId when present. Read schedule_view for the full instruction.',
    };
  }
  if (name === SCHEDULE_TOOL_NAMES.Create) {
    // Keep desktop Cron/interval/one-shot and IM delivery semantics on LobsterScheduler.
    return {
      name,
      description: 'Create a scheduled task (defaults to originating IM chat when applicable; pass deliveryTarget="desktop" for desktop-only).',
      inputSchema: {
        type: 'object',
        properties: {
          title: compactTitle,
          prompt,
          ...SCHEDULE_TIMING_AND_DELIVERY_PROPERTIES,
          enabled: { type: 'boolean', description: 'Default true.' },
        },
        required: ['title', 'prompt', 'scheduleKind'],
      },
    };
  }
  if (name === SCHEDULE_TOOL_NAMES.Edit) {
    return {
      name,
      description: 'Update, reschedule, pause, resume, or delete by id. Read schedule_view first and pass expectedUpdatedAt. Use update_prompt for instruction-only edits; omit timing/delivery fields to keep them. Check result; re-read on conflict, never repeat unchanged failed calls.',
      inputSchema: {
        ...parameters,
        properties: {
          id,
          action: {
            ...action,
            enum: [UPDATE_PROMPT, ...action.enum],
            description: 'update_prompt replaces prompt only; update edits provided fields; delete takes no patch fields.',
          },
          prompt,
          title: compactTitle,
          active: { ...active, description: 'false pauses, true resumes; omit to keep.' },
          expectedUpdatedAt: { ...expectedUpdatedAt, description: 'updatedAt from schedule_view; rejects stale edits.' },
          ...SCHEDULE_TIMING_AND_DELIVERY_PROPERTIES,
        },
      },
    };
  }
  return { name, description, inputSchema: parameters };
}
