export const SCHEDULE_TOOL_NAME = 'lobster_schedule';

export const SCHEDULE_DELIVERY_TARGET_ENUM = Object.freeze(['current_chat', 'desktop']);

/**
 * Reject scheduled task management calls originating from a delegated subagent,
 * mirroring DSH's `@deepseek-ai/dsh-tool-schedule` delegation depth guard.
 */
export function assertScheduleToolAllowedForCaller(agent, delegationDepthOf) {
  if (!agent) return;
  const depth = typeof delegationDepthOf === 'function' ? delegationDepthOf(agent) : 0;
  if (depth > 0 || agent.session?.header?.origin === 'subagent') {
    throw new Error('A delegated subagent cannot use scheduled tasks.');
  }
}
