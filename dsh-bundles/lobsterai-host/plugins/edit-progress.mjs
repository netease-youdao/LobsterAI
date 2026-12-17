import { createUserMessage, LlmError } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';

import { EditProgress, REPEATED_FAILURE, REPEATED_STATE } from './edit-progress-policy.mjs';
import { goalRoundReminder } from './goal-round-context.mjs';

const REVIEW = 'Check the requested deliverable against the file now. If the intended change is present, finish. Otherwise read the relevant lines and choose a different, verifiable edit.';

export function apply(ctx) {
  const states = new WeakMap();
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const state = states.get(exec.agent);
    const decision = await next();
    if (state && state === states.get(exec.agent) && !exec.signal?.aborted) state.record(exec, result, decision);
    return decision;
  });
  ctx.on('agent/pre-step', async ({ agent, turn, messages }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    let state = states.get(agent);
    if (!state || state.turn !== turn || messages.some(message => message.source?.kind === 'user')) {
      state = new EditProgress(turn);
      states.set(agent, state);
    }
    const action = state.advance();
    if (action === REPEATED_STATE || action === REPEATED_FAILURE) {
      states.delete(agent);
      const reason = action === REPEATED_FAILURE ? 'The same edit failed repeatedly.' : 'Edits repeatedly returned the file to the same state.';
      throw new LlmError(reason + ' Editing paused. Check the current file before continuing.', action);
    }
    const plan = state.takePlanReminder();
    const goal = await goalRoundReminder(ctx, agent, decision.messages);
    const text = goal ?? (action === 'warn' ? REVIEW : plan);
    if (text) {
      const notice = createUserMessage({ content: [{ type: 'text', text }],
        source: { kind: 'repeat-tool-reminder', form: 'notice', summary: goal ? 'Goal progress' : 'Review edit progress' } });
      // The journal must distinguish this runtime notice from an independent user input.
      appendPluginRecord(agent.session, 'plugin:lobsterai/passive-context', { id: notice.id, kind: notice.source.kind });
      return { ...decision, messages: [...decision.messages, notice] };
    }
    return decision;
  });
}
