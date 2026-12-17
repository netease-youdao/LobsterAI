import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { compactCheckpointSource, toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

import { convertLegacyMessage, legacyProvider, packLegacyCheckpoint, sameLegacyMessage } from './legacy-context-messages.mjs';
import { estimateMessageTokens } from './model-bridge-helpers.mjs';
import { readLegacyContext } from './legacy-openclaw-context.mjs';

// Only the desktop pre-seeder writes an empty system placeholder and model messages
// with this provider. Close the span at the last complete synthetic turn; real DSH
// turns have request headers, streamed attempts, and their own system/context events.
async function seedSurface(session) {
  const head = session.eventAt(2);
  if (session.inheritedEventCount || head?.type !== 'system/message' || head.data.message.content.length
    || session.eventAt(3)?.type !== 'user/message' || session.surface.nodes[1] !== 3) return [];
  const nodes = [];
  let completed = 0;
  let legacyAssistant = false;
  const events = await session.readEvents();
  if (session.seq !== events.length) return [];
  for (const event of events) {
    switch (event.type) {
      case 'system/message':
        if (event.seq !== 2) return finish();
        break;
      case 'assistant/message':
        if (event.data.message.source?.provider !== legacyProvider) return finish();
        legacyAssistant = true;
        nodes.push(event.seq);
        break;
      case 'user/message':
      case 'tool/result':
        if (event.surfaceOp !== 'append') return finish();
        nodes.push(event.seq);
        break;
      case 'turn/end':
        if (event.data.reason?.kind !== 'completed') return finish();
        completed = nodes.length;
        break;
      case 'turn/start':
      case 'step/start':
      case 'step/end':
      case 'tool/call':
      case 'session/title':
        break;
      default:
        return finish();
    }
  }
  return finish();

  function finish() {
    // The offline seeder allocated a bare UUID. Native DSH sessions use session-<uuid>.
    if (!completed || (!legacyAssistant && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(session.id))) return [];
    const seed = nodes.slice(0, completed);
    const surface = session.surface.nodes;
    const first = surface.indexOf(seed[0]);
    // A completed native checkpoint already owns the replaced prefix. In
    // particular, a failed or cancelled attempt does not replace any node.
    return first >= 0 && seed.every((seq, i) => surface[first + i] === seq) ? seed : [];
  }
}

/** Install a proven OpenClaw boundary once, before auto-compaction sees the imported history. */
export async function restoreLegacyContext(ctx, session) {
  if (!process.env.DSH_HOME || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null) return;
  const seed = await seedSurface(session);
  if (!seed.length) return;
  const context = await readLegacyContext(path.dirname(process.env.DSH_HOME), session.id);
  if (!context) return;
  const messages = [];
  for (const message of context.messages) messages.push(await convertLegacyMessage(message, ctx.attachments));
  // Reading JSONL and importing images may yield. Do not replace a surface
  // that another owner already compacted, or write into a newly opened turn.
  if (session.surface.nodes[1] !== seed[0] || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null) return;
  let cut = seed.length;
  let kept = messages.length;
  while (cut && kept && sameLegacyMessage(messages[kept - 1], session.deriveEventMessage(session.eventAt(seed[cut - 1])))) {
    cut--;
    kept--;
  }
  // Leave a native slot for the old summary even when every imported row was retained.
  if (!cut) {
    cut++;
    kept++;
  }
  // If the cut bisects a tool exchange, carry that whole exchange together.
  while (cut < seed.length && !toolPairingBalancedAfter(session, seed[cut - 1])) {
    cut++;
    kept++;
  }
  if (!toolPairingBalancedAfter(session, seed[cut - 1])) return;
  await installCheckpoint(ctx, session, seed.slice(0, cut), null,
    packLegacyCheckpoint(context.summary, messages.slice(0, kept)));
  ctx.logger.info('Restored OpenClaw context boundary for %s (%d imported nodes covered, %d retained messages).',
    session.id, cut, context.messages.length);
}

// The desktop seeder stores each user request in one text block. Excerpt
// that block locally so an oversized paste does not erase the task itself.
function fitLegacyRequest(user, budget, model) {
  if (estimateMessageTokens(user, 'pressure', model) <= budget) return user;
  const [block] = user.content;
  if (user.content.length !== 1 || block?.type !== 'text') return;
  const text = block.text;
  for (let width = Math.min(budget, Math.floor((text.length - 1) / 2)); width > 0; width = Math.floor(width / 2)) {
    const head = text.slice(0, width).replace(/[\uD800-\uDBFF]$/, '');
    const tail = text.slice(-width).replace(/^[\uDC00-\uDFFF]/, '');
    if (!head || !tail) return;
    const excerpt = { ...user, content: [{ type: 'text', text: head + '\n[… middle omitted …]\n' + tail }] };
    if (estimateMessageTokens(excerpt, 'pressure', model) <= budget) return excerpt;
  }
}

// Called before the first native step, only when imported history alone is
// already over the model's pressure threshold and no restored boundary exists.
export async function limitFirstLegacyTurn(ctx, session, retainTokens, model) {
  const { openTurnStartSeq } = ctx.agents.turnBoundaryOf(session);
  if (openTurnStartSeq == null || session.requestHeader()) return false;
  const seed = await seedSurface(session);
  if (!seed.length || session.surface.nodes.length !== seed.length + 1) return false;
  const last = seed.at(-1);
  // The seeder closes its last step and turn directly after the last message.
  // A one-turn seed may also end with session/title. Other metadata may be
  // appended on activation, but a prior live turn must never be windowed.
  const end = session.eventAt(last + 2);
  const turn = session.eventAt(openTurnStartSeq)?.data.turn;
  if (end?.type !== 'turn/end' || end.data.turn + 1 !== turn || last >= openTurnStartSeq) return false;

  let cut = seed.length;
  let tokens = 0;
  for (let i = seed.length - 1; i >= 0; i--) {
    const event = session.eventAt(seed[i]);
    tokens += estimateMessageTokens(session.deriveEventMessage(event), 'pressure', model);
    if (tokens > retainTokens) break;
    if (event.type === 'user/message') cut = i;
  }
  if (!cut || !toolPairingBalancedAfter(session, seed[cut - 1])) return false;
  // One large tool result can exhaust the entire retention budget. Keep the
  // last user's request as historical context without replaying an orphan tool.
  const retained = [];
  if (cut === seed.length && retainTokens > 0) {
    const lastUser = seed.findLast(seq => session.eventAt(seq).type === 'user/message');
    const user = session.deriveEventMessage(session.eventAt(lastUser));
    const request = fitLegacyRequest(user, retainTokens, model);
    if (request) retained.push(request);
  }
  const notice = cut === seed.length
    ? 'Earlier conversation turns exceeded the available history budget. No complete prior turn is included.'
    : 'Only recent complete conversation turns are included. Earlier history is unavailable in this context.';
  await installCheckpoint(ctx, session, seed.slice(0, cut), turn, packLegacyCheckpoint(notice, retained));
  ctx.logger.info('Limited first OpenClaw continuation for %s (%d of %d imported nodes retained).',
    session.id, seed.length - cut, seed.length);
  return true;
}

async function installCheckpoint(ctx, session, shadowed, turn, { content: summary, provenance }) {
  const start = shadowed[0];
  const end = shadowed.at(-1);
  const compactionId = randomUUID();
  const lifecycle = { compactionId, turn };
  const opening = session.seq;
  const selection = new Set(shadowed);
  const shadowedTokenCount = ctx.tokenMeter.measure(session).nodes.reduce(
    (sum, node) => sum + (selection.has(node.seq) ? node.heuristicTokens : 0), 0,
  );
  // A single native batch preserves every existing event number, native tail,
  // session binding and fork reference, including turns added since upgrading.
  session.append([
    ['compaction/start', lifecycle],
    ['compaction/summary', { compactionId, summary, shadowedRange: { start, end }, shadowedSeqs: shadowed,
      shadowedTokenCount, provider: legacyProvider, model: legacyProvider }],
    ['user/message', createUserMessage({ content: summary, source: { ...compactCheckpointSource(compactionId), ...provenance } }), {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end }, sourceEventSeqs: [opening, opening + 1, ...shadowed],
    }],
    ['compaction/end', lifecycle],
  ]);
  await ctx.sessions.flush(session);
}
