const TOOL_LIMITS = 'Apply the objective’s tool restrictions to every step, including initial inspection. For a file-tools-only request use glob, grep and read for discovery, never a shell, even to list the directory. Use the native goal tools for goal status.';

// A pause consumes a round even if it produced no assistant message. Keep
// the driver's original goal messages intact: they are reservation receipts.
export async function goalRoundReminder(ctx, agent, messages) {
  if (messages.some(message => message.source?.kind === 'goal')) return TOOL_LIMITS;
  if (!messages.some(message => message.source?.kind === 'tool-goal'
    && message.content.some(block => block.type === 'text' && /^<goal_(complete|blocked)>/.test(block.text)))) return;
  const goal = ctx.get('goals')?.get(agent);
  if (!Number.isSafeInteger(goal?.roundsStarted) || goal.roundsStarted < 1) return;
  const { session } = agent;
  const events = await session.readEvents(Math.max(0, session.seq - 512));
  const interrupted = [];
  let round;
  for (const { type, data } of events) {
    if (type === 'user/message' && data.source?.kind === 'goal' && data.source.goalId === goal.id) {
      round = data.source.round;
    } else if (type === 'turn/end') {
      if (round && round < goal.roundsStarted && data.reason?.kind === 'aborted') interrupted.push(round);
      round = undefined;
    }
  }
  return 'This turn is goal round ' + goal.roundsStarted + '. Work done in this turn belongs to that round alone. '
    + (interrupted.length ? 'Interrupted rounds: ' + interrupted.join(', ') + '. ' : '')
    + 'If reporting rounds, use the recorded numbers. Do not combine them or infer them from steps. Give the closing message now without calling tools.';
}
