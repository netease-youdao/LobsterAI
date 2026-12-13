import { createUserMessage, LlmError } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';

import { EditProgress, REPEATED_FAILURE, REPEATED_STATE } from './edit-progress-policy.mjs';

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
    const state = states.get(agent);
    if (!state || state.turn !== turn || messages.some(message => message.source?.kind === 'user')) {
      states.set(agent, new EditProgress(turn));
      return decision;
    }
    const action = state.advance();
    if (action === REPEATED_STATE || action === REPEATED_FAILURE) {
      states.delete(agent);
      const reason = action === REPEATED_FAILURE ? 'The same edit failed repeatedly.' : 'Edits repeatedly returned the file to the same state.';
      throw new LlmError(reason + ' Editing paused. Check the current file before continuing.', action);
    }
    if (action === 'warn') {
      const notice = createUserMessage({ content: [{ type: 'text', text: REVIEW }],
        source: { kind: 'repeat-tool-reminder', form: 'notice', summary: 'Review edit progress' } });
      // The journal must distinguish this runtime notice from an independent user input.
      appendPluginRecord(agent.session, 'plugin:lobsterai/passive-context', { id: notice.id, kind: notice.source.kind });
      return { ...decision, messages: [...decision.messages, notice] };
    }
    return decision;
  });
}
