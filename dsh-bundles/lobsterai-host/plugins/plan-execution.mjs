// planMode is isolated per preset. The shared projection exposes the mode
// committed for this step, including after resume/fork. A pending exit does
// not authorize any other calls in the approval batch.
const planKeys = new Set(['plan']);
const inspectionTools = new Set([
  'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'get_goal', 'ask_user_question', 'exit_plan_mode',
]);

export function planState(ctx, session) {
  const snapshot = ctx.get?.('sessionProjections')?.getProjections?.(session, planKeys);
  if (snapshot?.error) return { error: true };
  return snapshot?.values.plan;
}

// Only inspection and native questions are available before approval. A
// generic shell, arbitrary plug-in or delegation is not a read-only tool.
export function planToolDenial(ctx, exec) {
  if (inspectionTools.has(exec.name)) return;
  const agents = ctx.get?.('agents');
  let agent = exec.agent ?? agents?.currentInitiator?.() ?? agents?.get?.(exec.sessionId);
  const seen = new Set();
  while (agent?.session && !seen.has(agent)) {
    seen.add(agent);
    const plan = planState(ctx, agent.session);
    if (plan?.error) return 'Cannot determine plan status. No action was performed.';
    if (plan?.active) {
      return 'Plan mode is active. No action was performed. Do not retry this tool. '
        + 'Submit the proposed work for approval now using exit_plan_mode with a # heading.';
    }
    const header = agent.session.header;
    if (header?.origin !== 'subagent') return;
    agent = agents?.get?.(header.parentSession);
  }
}
