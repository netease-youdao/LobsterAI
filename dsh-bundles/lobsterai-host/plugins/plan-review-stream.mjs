import { randomUUID } from 'node:crypto';
import { planState } from './plan-execution.mjs';

// Only the local interactive agent loop can present a native plan review.
// Leave title generation, compaction, delegated agents and IM untouched.
export function shouldReviewPlan(ctx, bound, options) {
  if (!bound || bound.userQuestionsDisabled || bound.remoteRequestId || Array.isArray(bound.remoteAllowedAgentIds)
    || options.signal?.aborted || !options.tools?.some(tool => tool.name === 'exit_plan_mode')) return false;
  const session = ctx.get('agents')?.get(options.sessionId)?.session;
  return !!session && session.header?.origin !== 'subagent' && planState(ctx, session)?.active === true;
}

// If the provider only explains why chat approval is insufficient, the
// immediately dismissed native review is the only plan we can re-present.
// Never search past a revision, another turn or a mode change.
function dismissedPlan(messages) {
  let result;
  let inputs = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.source?.kind === 'plan-mode') return;
    if (message.source?.kind === 'user' && ++inputs > 1) return;
    if (message.role === 'tool') {
      if (result || message.isError || !message.content[0]?.text?.startsWith('The user dismissed the plan review')) return;
      result = message;
    }
    if (message.role !== 'assistant') continue;
    if (!result || inputs !== 1) return;
    const call = message.content.find(block => block.type === 'tool-call'
      && block.name === 'exit_plan_mode' && block.id === result.toolCallId);
    if (!call) return;
    try {
      const { plan } = JSON.parse(call.arguments);
      return typeof plan === 'string' && /^#\s+\S/.test(plan) ? plan : undefined;
    } catch { return; }
  }
}

function planFromText(text, messages) {
  const wrapped = /^<proposed_plan>\s*([\s\S]*?)\s*<\/proposed_plan>$/i.exec(text.trim());
  let plan = (wrapped?.[1] ?? text).trim();
  // Some providers repeat the entire short proposal in the same completion.
  const middle = Math.floor(plan.length / 2);
  const first = plan.slice(0, middle).trim();
  if (first && first === plan.slice(Math.ceil(plan.length / 2)).trim()
    && (plan.length % 2 === 0 || /\s/.test(plan[middle]))) plan = first;
  if (!plan || /^(?:无法|抱歉|请提供|请补充|I (?:can't|cannot|need)\b)/i.test(plan)) return;
  // A mode status or a question about the plan is not a proposal. Accept
  // structured steps, an explicit proposal label or a concrete intention.
  if (/[?？]$/.test(plan) && !/(?:批准|执行|approve|proceed)[^?？\n]{0,12}[?？]$/i.test(plan)) return;
  const steps = /^(?:[-*]\s+|\d+[.)、]\s*)\S/m.test(plan);
  const label = /(?:计划|方案|步骤|\bplan|\bproposal)\s*[*_]*[：:]\s*\S/i.test(plan);
  const heading = /^#{1,6}\s+[^\n]+\n\s*\S/.test(plan);
  // Instructions for using the approval UI can themselves be a numbered
  // list. Never turn that explanation into the work being authorized.
  if (!wrapped && !label && !heading && /计划模式|exit_plan_mode|plan mode/i.test(plan)) {
    return /审批|批准|approv/i.test(plan) ? dismissedPlan(messages) : undefined;
  }
  const intent = /(?:计划|拟|将)(?:在|会|用|通过|创建|新建|写入|修改|先)|(?:批准|确认|审批通过)后|\b(?:I|we)(?: will|'ll)\b|\bupon approval\b/i.test(plan);
  if (!wrapped && !steps && !label && !intent && !heading) return;
  return /^#\s+\S/.test(plan) ? plan : '# ' + plan.replace(/^#{2,6}\s+/, '');
}

// DSH's pi-ai adapter requires one replay entry per emitted block. Keep the
// original thinking metadata for follow-up requests (including revisions),
// drop all signatures on replaced text, and append one unsigned tool call.
function reviewFinish(replay) {
  const finish = { type: 'finish', reason: { kind: 'tool-calls' } };
  if (replay?.response?.kind !== 'pi-ai' || replay.response.version !== 2 || !Array.isArray(replay.blocks)) return finish;
  const blocks = replay.blocks.filter(block => block.type === 'reasoning');
  return {
    ...finish,
    replayState: {
      response: { ...replay.response, stopReason: 'toolUse' },
      blocks: [...blocks, { type: 'tool-call' }],
    },
  };
}

// Normalize a text-only proposal before the assistant message is committed.
// The native tool still validates the plan, asks the user and controls exit.
export async function* reviewPlanStream(source, signal, messages = []) {
  const buffered = [];
  const blocks = new Map();
  let passThrough = false;
  for await (const chunk of source) {
    if (passThrough) {
      yield chunk;
      continue;
    }
    const kind = chunk.type === 'block-start' ? chunk.blockType : chunk.block?.type;
    if (chunk.type === 'tool-call-delta' || (kind && kind !== 'text' && kind !== 'reasoning')) {
      yield* buffered;
      yield chunk;
      // A native call, including a clarification, always takes precedence.
      buffered.length = 0;
      blocks.clear();
      passThrough = true;
      continue;
    }
    if (chunk.type === 'text-delta') blocks.set(chunk.index, (blocks.get(chunk.index) ?? '') + chunk.text);
    if (chunk.type === 'block-end' && chunk.block.type === 'text') blocks.set(chunk.index, chunk.block.text);
    if (chunk.type === 'finish') {
      const plan = !signal?.aborted && chunk.reason.kind === 'stop' && planFromText([...blocks.values()].join('\n'), messages);
      if (!plan) {
        yield* buffered;
        yield chunk;
      } else {
        const id = 'call_' + randomUUID().replaceAll('-', '');
        const name = 'exit_plan_mode';
        const args = JSON.stringify({ plan });
        const index = blocks.keys().next().value;
        for (const part of buffered) if (!blocks.has(part.index)) yield part;
        yield { type: 'block-start', index, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args };
        yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } };
        yield reviewFinish(chunk.replayState);
      }
      buffered.length = 0;
    } else if (buffered.length || chunk.type === 'text-delta' || chunk.blockType === 'text' || chunk.block?.type === 'text') {
      buffered.push(chunk);
    } else {
      yield chunk;
    }
  }
  yield* buffered;
}
