import { apply as registerNativeScheduleTools } from '@deepseek-ai/dsh-tool-schedule';

import { SCHEDULE_TOOL_NAMES } from './host-tools-helpers.mjs';

const UPDATE_PROMPT = 'update_prompt';

// The upstream plugin exports a Cordis registrar, not individual definitions.
// Capture its registrations in a private scope. Providing a global ctx.schedule
// would also activate the preset tools with Host-wide (unscoped) reads.
export function desktopScheduleTools(legacySchema, bridgeTool) {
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
    const spec = desktopSpec(native, legacySchema.properties);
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
        // Native presenters validate their original schemas again on history replay.
        if (name === SCHEDULE_TOOL_NAMES.Edit && args?.action === UPDATE_PROMPT) {
          return native.presentCall({ ...args, action: 'update' });
        }
        if (name === SCHEDULE_TOOL_NAMES.Create && typeof args?.title === 'string' && args.scheduleKind) {
          return { card: 'generic', title: name, kind: 'other', rawInput: args.title };
        }
        return native.presentCall(args);
      },
    };
  });
}

function desktopSpec({ name, description, parameters }, timing) {
  const { id, title, prompt, active, action, expectedUpdatedAt } = parameters.properties;
  const compactTitle = { ...title, description: 'Concise task name.' };
  if (name === SCHEDULE_TOOL_NAMES.List) {
    return {
      name, inputSchema: parameters,
      description: description + ' For "this task", use currentTaskId when present. Read schedule_view for the full instruction.',
    };
  }
  if (name === SCHEDULE_TOOL_NAMES.Create) {
    // Keep existing Cron/interval/one-shot semantics. Do not project an RRULE
    // or a native Session target onto a different desktop execution policy.
    const { scheduleKind, cronExpr, tz, everyMinutes, at } = timing;
    return {
      name,
      description: 'Create a desktop scheduled task (defaults to originating IM chat when applicable; use lobster_schedule for explicit delivery).',
      inputSchema: {
        type: 'object', properties: { title: compactTitle, prompt, scheduleKind, cronExpr, tz, everyMinutes, at },
        required: ['title', 'prompt', 'scheduleKind'],
      },
    };
  }
  if (name === SCHEDULE_TOOL_NAMES.Edit) {
    return {
      name,
      description: 'Update, pause, resume, or delete by id. Read schedule_view first and pass expectedUpdatedAt. Use update_prompt for instructions, lobster_schedule for timing/delivery. Check result; re-read on conflict, never repeat unchanged failed calls.',
      inputSchema: {
        ...parameters,
        properties: {
          id,
          action: {
            ...action, enum: [UPDATE_PROMPT, ...action.enum],
            description: 'update_prompt replaces prompt only; update edits title/prompt/active; delete takes no patch fields.',
          },
          prompt, title: compactTitle,
          active: { ...active, description: 'false pauses, true resumes; omit to keep.' },
          expectedUpdatedAt: { ...expectedUpdatedAt, description: 'updatedAt from schedule_view; rejects stale edits.' },
        },
      },
    };
  }
  return { name, description, inputSchema: parameters };
}
