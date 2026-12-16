const fs = require('node:fs');
const path = require('node:path');

// Called after the assistant message and its usage have been committed. A null
// step result keeps the current turn (and its cancellation signal) alive.
function continueTruncatedStep(agent, decision, message, signal) {
  signal.throwIfAborted();
  // DSH keeps max-tokens for the rest of the turn, even after a successful
  // follow-up. Let any already queued steer determine the final outcome.
  if (agent.inbox.nextStep.length > 0) return null;

  if (agent.loopCtx.bail(agent, 'lobsterai/native-output-limit', message.source) === true) {
    return { kind: 'max-tokens' };
  }

  const sourceKind = 'lobsterai-output-continuation';
  const hasText = message.content.some(block => block.type === 'text' && block.text.trim().length > 0);
  const retryWithoutText = decision.messages.some(input => input.source.kind === sourceKind && input.source.withoutText);
  if (!hasText && retryWithoutText) {
    throw new LlmError('The continuation reached the output limit again without producing an answer.', 'LOBSTER_OUTPUT_NO_PROGRESS');
  }

  const notice = createUserMessage({
    source: { kind: sourceKind, withoutText: !hasText },
    content: [{
      type: 'text',
      text: 'Your previous response reached its output limit. Continue the original task from the cutoff. '
        + 'Use existing results, avoid repeating text or completed actions, and give the answer or take the next concrete step.',
    }],
  });
  appendLobsterContinuationContext(agent.session, 'plugin:lobsterai/passive-context', { id: notice.id, kind: sourceKind });
  agent.inject(notice);
  return null;
}

module.exports = {
  description: 'continue output-limited agent steps in the same cancellable turn',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js');
    const importLine = 'import { appendPluginRecord as appendLobsterContinuationContext } from "@deepseek-ai/dsh-session-store";';
    const before = 'if (finish.kind === "max-tokens") return { kind: "max-tokens" };';
    const after = 'if (finish.kind === "max-tokens") return continueTruncatedStep(this, decision, message, signal);';
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes(importLine) && source.includes(after) && source.includes(continueTruncatedStep.toString())) return;
    if (source.split(before).length !== 2) throw new Error('Pinned DSH max-tokens branch changed');
    const prefix = source.includes(importLine) ? '' : `${importLine}\n`;
    fs.writeFileSync(file, prefix + source.replace(before, after) + '\n' + continueTruncatedStep.toString() + '\n');
  },
};
